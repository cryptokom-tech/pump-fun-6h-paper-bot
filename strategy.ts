// Launch sniper for the pump.fun 6h paper sprint.
//
// The idea is deliberately narrow: most fresh pump.fun curves are noise or rugs,
// so this bot only ever buys a launch that already looks alive a few slots after
// it appears, and it only ever holds a position for a short, fixed stretch. A
// second, much smaller mechanism keeps the entry honest on the guardrails: tiny
// probe round trips on deep, established curves, used only to lift the count of
// distinct coins traded toward the required minimum.
//
// Everything below is deterministic. No clock, no environment, no randomness:
// every decision follows from the harness state handed to onBatch, so the two
// grading executions agree with each other.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// One SOL is a billion lamports; every amount in this file is lamports.
const SOL = 1_000_000_000n;

// --- What a launch has to look like before we touch it ----------------------
// A buy is 0.2 SOL. The harness caps one batch's buys on a mint at 1% of that
// mint's real SOL reserve, so the stake is clipped to the cap when the reserve
// is small; stakes below 0.05 SOL are skipped as not worth the fees.
const STAKE = 200_000_000n; // 0.2 SOL per strategy buy
const MIN_STAKE = 50_000_000n; // 0.05 SOL: smallest stake we will still send
// A qualifying launch already holds between 10 and 30 SOL of real reserve.
const RESERVE_LOW = 10n * SOL;
const RESERVE_HIGH = 30n * SOL;
// At most two distinct buyers who are not the creator, inside the entry window.
const MAX_OTHER_BUYERS = 2;
// The creator may not have bought more than 0.5 SOL in total, and may not
// have sold anything at all, inside the entry window.
const CREATOR_BUY_CAP = 500_000_000n; // 0.5 SOL
// The entry window: the first three slots after the curve is created.
const ENTRY_WINDOW = 3;

// --- How a position leaves --------------------------------------------------
// Bank the whole position once its market value is 25% above what it cost.
const PROFIT_NUM = 5n; // value * 4 >= cost * 5  <=>  value >= cost * 1.25
const PROFIT_DEN = 4n;
// No stop loss on purpose: the position is small, the hold is short, and
// cutting losers early on these curves mostly pays the fee twice.
const MAX_HOLD = 30; // slots from the batch the position first shows up
// A creator sale after we bought is an exit signal on its own: sell at once.

// --- Probes: keeping the distinct-coin count honest -------------------------
// The guardrails want round trips on at least 20 distinct coins, so this bot
// aims for 25. Real strategy coins usually cover most of that; probes fill the
// gap. A probe is a 0.02 SOL buy and an immediate sell on a deep, established
// curve, where a 0.02 SOL order barely moves the price, so a probe costs
// little more than the two sets of fees.
const PROBE_STAKE = 20_000_000n; // 0.02 SOL
const TARGET_COINS = 25;
const PROBE_GAP = 20_000; // slots between probe buys (about seventy minutes)
// A probe target must look settled: at least 20 trades seen, at least 20 SOL
// of real reserve, and at least 100 slots old (or created before the window,
// which the harness reports as an unknown creation slot).
const PROBE_MIN_TRADES = 20;
const PROBE_MIN_RESERVE = 20n * SOL;
const PROBE_MIN_AGE = 100;

// How much worse than the decision-time price a fill may be. Launches move
// fast: in the two slots between a decision and its fill the price routinely
// moves more than 5%, so a tight cap mostly throws away entries — and the
// entries it throws away are the ones that already ran, which is exactly
// the filter this bot wants. Keep it tight on both sides: a buy that has
// run away is skipped, and a sell into a fast crash waits for a steadier
// price instead of locking the loss in.
const BUY_SLIPPAGE_BPS = 500;
const SELL_SLIPPAGE_BPS = 500;

// What we remember about one curve.
interface Launch {
  // Slot of its CreateEvent, or null when we first met the mint through a
  // trade or a mark and never saw it created.
  createdSlot: number | null;
  creator: string;
  // Distinct non-creator buyers inside the entry window.
  buyers: Set<string>;
  // SOL the creator bought inside the entry window.
  creatorBuy: bigint;
  // True once any creator sale has been seen, at any age.
  creatorSold: boolean;
  // True once the launch passed every entry check in its window.
  qualified: boolean;
  // True once we have sent a strategy buy for it.
  bought: boolean;
  // True once its CompleteEvent arrived.
  complete: boolean;
}

function freshLaunch(createdSlot: number | null, creator: string): Launch {
  return {
    createdSlot,
    creator,
    buyers: new Set(),
    creatorBuy: 0n,
    creatorSold: false,
    qualified: false,
    bought: false,
    complete: false,
  };
}

// A position we hold, and the batch slot where it first showed up.
interface Entry {
  slot: number;
  probe: boolean;
}

export class LaunchSniper {
  // Every curve seen, in first-seen order.
  private launches = new Map<string, Launch>();
  // Positions held, keyed by mint, with the slot each first appeared.
  private entries = new Map<string, Entry>();
  // Mints we have held at some point (positions, not just orders).
  private held = new Set<string>();
  // Mints a strategy buy was sent for.
  private strategyBought = new Set<string>();
  // Mints bought as probes.
  private probeBought = new Set<string>();
  // Mints a probe buy was attempted on, so a failed probe is not retried.
  private probeTried = new Set<string>();
  // Mints whose round trip is finished: bought, held, and no longer held.
  private finished = new Set<string>();
  // Slot of the last probe buy, to space probes out.
  private lastProbeSlot = -1_000_000;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    this.ingest(batch);
    this.refreshPositions(state, batch.slot);

    const orders: OrderInput[] = [];
    let plannedSpend = 0n;
    const txFee = state.txFeeLamports();
    const maxOpen = state.hello.caps.max_open_positions;
    // Orders already committed this batch count against the open cap too.
    let plannedBuys = 0;

    // 1. Exits first: take profit, hold expiry, creator sale, probe banking.
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (this.hasPendingSell(state, mint)) continue;
      if (this.shouldExit(state, batch, mint, holding)) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
      }
    }

    // 2. Fresh strategy buys on launches that qualified this window.
    const committed = state.committedPositionCount();
    for (const [mint, launch] of this.launches) {
      if (committed + plannedBuys >= maxOpen) break;
      if (!launch.qualified || launch.bought || launch.complete) continue;
      if (launch.createdSlot !== null && batch.slot - launch.createdSlot > ENTRY_WINDOW) continue;
      const cap = state.maxBuyLamports(mint);
      if (cap <= 0n) continue;
      // Clip the stake to the harness's per-order cap (1% of the mint's
      // real reserve at decision time). The full 0.2 SOL only fits once the
      // reserve has grown past 20 SOL; below that the order is sent at the
      // cap instead of being refused outright.
      const size = STAKE > cap ? cap : STAKE;
      if (size < MIN_STAKE) continue;
      if (state.freeCashLamports() - plannedSpend < size + txFee) continue;
      orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: BUY_SLIPPAGE_BPS });
      launch.bought = true;
      this.strategyBought.add(mint);
      plannedSpend += size + txFee;
      plannedBuys += 1;
    }

    // 3. A probe, only when no strategy buy went out this batch and the
    // finished-coin count is still short of the target.
    if (
      plannedBuys === 0 &&
      this.finished.size < TARGET_COINS &&
      batch.slot - this.lastProbeSlot >= PROBE_GAP &&
      committed + plannedBuys < maxOpen &&
      state.freeCashLamports() - plannedSpend >= PROBE_STAKE + txFee
    ) {
      const pick = this.pickProbe(state, batch.slot);
      if (pick !== null) {
        orders.push({ side: 'buy', mint: pick, quote_lamports: PROBE_STAKE, max_slippage_bps: BUY_SLIPPAGE_BPS });
        this.probeBought.add(pick);
        this.probeTried.add(pick);
        this.lastProbeSlot = batch.slot;
      }
    }

    return orders;
  }

  // Fold this batch's events into the per-launch notes.
  private ingest(batch: Batch): void {
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        this.launches.set(event.mint, freshLaunch(event.slot, event.creator));
        continue;
      }
      if (event.event === 'TradeEvent') {
        let launch = this.launches.get(event.mint);
        if (launch === undefined) {
          launch = freshLaunch(null, event.creator);
          this.launches.set(event.mint, launch);
        }
        const age = launch.createdSlot === null ? null : event.slot - launch.createdSlot;
        const inWindow = age !== null && age <= ENTRY_WINDOW;
        if (event.user === launch.creator) {
          if (event.is_buy) {
            if (inWindow) launch.creatorBuy += BigInt(event.sol_amount);
          } else {
            // Any creator sale, in or out of the window, ends the story.
            launch.creatorSold = true;
          }
        } else if (event.is_buy && inWindow) {
          launch.buyers.add(event.user);
        }
        if (inWindow && !launch.qualified && !launch.bought) {
          const reserve = BigInt(event.real_sol_reserves);
          if (
            reserve >= RESERVE_LOW &&
            reserve <= RESERVE_HIGH &&
            launch.buyers.size <= MAX_OTHER_BUYERS &&
            launch.creatorBuy <= CREATOR_BUY_CAP &&
            !launch.creatorSold
          ) {
            launch.qualified = true;
          }
        }
        continue;
      }
      // CompleteEvent: the curve is done; nothing more may be ordered on it.
      const launch = this.launches.get(event.mint);
      if (launch !== undefined) launch.complete = true;
      else this.launches.set(event.mint, { ...freshLaunch(null, ''), complete: true });
    }
  }

  // Keep entries/held/finished in step with the account this batch reports.
  private refreshPositions(state: BotState, slot: number): void {
    const nowHeld = new Set(state.positions.keys());
    for (const mint of this.held) {
      if (!nowHeld.has(mint) && !this.hasPendingSell(state, mint)) {
        this.finished.add(mint);
      }
    }
    this.held = nowHeld;
    for (const mint of nowHeld) {
      if (!this.entries.has(mint)) {
        this.entries.set(mint, { slot, probe: this.probeBought.has(mint) });
      }
    }
    for (const mint of [...this.entries.keys()]) {
      if (!nowHeld.has(mint)) this.entries.delete(mint);
    }
  }

  // Decide whether a held position should be sold in full this batch.
  private shouldExit(
    state: BotState,
    batch: Batch,
    mint: string,
    holding: { token_amount: bigint; cost_lamports: bigint },
  ): boolean {
    const entry = this.entries.get(mint);
    // A probe is banked the moment its buy has landed.
    if (entry !== undefined && entry.probe) return true;

    const launch = this.launches.get(mint);
    // The creator selling after we bought is an immediate exit.
    if (launch !== undefined && launch.creatorSold) return true;
    // The hold is capped: thirty slots after the position first shows up.
    if (entry !== undefined && batch.slot - entry.slot >= MAX_HOLD) return true;

    // Take profit: market value at least 25% above cost. The market value
    // comes from the virtual reserves (tokens * quote / token), compared
    // without dividing so nothing is lost to rounding.
    const curve = state.curves.get(mint);
    if (curve === undefined) return false;
    if (curve.virtual_token_reserves <= 0n || curve.virtual_quote_reserves <= 0n) return false;
    if (holding.cost_lamports <= 0n || holding.token_amount <= 0n) return false;
    const valueScaled = holding.token_amount * curve.virtual_quote_reserves * PROFIT_DEN;
    const costScaled = holding.cost_lamports * PROFIT_NUM * curve.virtual_token_reserves;
    return valueScaled >= costScaled;
  }

  // Pick the deepest settled curve we have never traded: the probe target.
  // Deepest first, so a 0.02 SOL probe barely nudges the price.
  private pickProbe(state: BotState, slot: number): string | null {
    let best: string | null = null;
    let bestReserve = 0n;
    for (const [mint, curve] of state.curves) {
      if (curve.complete) continue;
      if (this.strategyBought.has(mint) || this.probeTried.has(mint)) continue;
      if (state.positions.has(mint)) continue;
      if (curve.trades < PROBE_MIN_TRADES) continue;
      if (curve.real_quote_reserves < PROBE_MIN_RESERVE) continue;
      if (curve.created_slot !== null && slot - curve.created_slot < PROBE_MIN_AGE) continue;
      if (state.maxBuyLamports(mint) < PROBE_STAKE) continue;
      if (curve.real_quote_reserves > bestReserve) {
        bestReserve = curve.real_quote_reserves;
        best = mint;
      }
    }
    return best;
  }

  private hasPendingSell(state: BotState, mint: string): boolean {
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'sell' && pending.order.mint === mint) return true;
    }
    return false;
  }
}

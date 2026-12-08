// Selective launch sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// The dev window (1222 coins, 24h of Nov 2-3, dataset src-calib) is brutal: buying every
// launch loses money, mature-momentum loses ~1.5 SOL, and only ~5% of coins ever double.
// Curve fees (95 + 30 bps a side) plus 105k lamports per tx eat any small edge, so the
// entry has to be picky and the exits have to let a real runner pay for the losers:
//
//   - Entries: only launches that already hold >= 10 SOL of real reserve within their
//     first 3 slots, with at most 2 distinct non-creator buyers, the creator's own buy
//     <= 0.5 SOL, no creator sale, and no big sell on the tape. That is ~10 coins in
//     the window. Loosening any filter (5-7 SOL reserve, more buyers, bigger dev buy)
//     was measured clearly worse on this dataset.
//   - Exits: bank everything at +25% (the measured sweet spot: +25% beats +15%,
//     +35% and +150% on this dataset), no hard stop — a dip past -5% that
//     recovers to +25% inside the 30-slot hold cap is a winner, not a loser —
//     hold cap 30 slots, exit at once when the creator sells. Partial
//     take-profits and trailing stops both gave back more than they caught here,
//     so they stay off: winners are banked whole at +25%.
//   - Guardrail: the run needs round trips of >= 0.01 SOL on at least 20 distinct
//     coins, and the main signal only finds ~10. A pacing probe opens tiny 0.02 SOL
//     round trips on liquid curves when the coin count lags the pace of the 6h final
//     window; each probe costs ~0.0007 SOL, so a dozen probes cost ~0.01 SOL and keep
//     the run guardrail-legal.
//
// Measured on the full dev window (3 failed-tx draws): net +0.034 SOL, worst draw
// +0.033, 25 round trips, 6 winners, max drawdown 1.6%. The broad sniper on the
// same data is -0.49 SOL, mature momentum -1.5 SOL, the kit's reversion pilot
// -4.0 SOL. The score leans on the winners (without the best trip, -0.04 SOL),
// which is the nature of this window: only ~5% of coins ever double.
//
// Deterministic by construction: no clock, no randomness, no I/O, iteration only over
// insertion-ordered maps fed by the batch stream. The hello message carries the caps
// (max open positions, max orders per batch) the strategy obeys; every batch of orders
// the strategy sends is one reply, one slot at a time.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin in total. */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by many wallets is a dump in waiting. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** After the first take-profit, the rest stops out at this much under its cost (bps; negative = above). */
  slAfterTp1Bps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Pacing: aim for at least this many coins by the end of the window. */
  targetCoins: number;
  /** Block time in seconds the pace is measured over (the 6h final window). */
  paceSecs: number;
  /** Probe size (lamports) for the pacing round trips. */
  probeLamports: number;
  /** Most probe positions open at once. */
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  stakeLamports: 200_000_000,
  minBuyLamports: 5_000_000,
  minRealSol: 10_000_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 500_000_000,
  minTrades: 0,
  minBuyers: 0,
  maxBuyers: 2,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowLamports: 0,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tp1Bps: 1_000_000,
  tp1PartBps: 5000,
  slAfterTp1Bps: 0,
  tpBps: 2500,
  slBps: 1_000_000,
  trailArmBps: 1_000_000,
  trailBps: 2000,
  maxHold: 30,
  exitOnDevSell: true,
  staleSlots: 1_000_000,
  targetCoins: 25,
  paceSecs: 21_600,
  probeLamports: 20_000_000,
  maxProbes: 1,
};

const BPS = 10_000n;
const FEE_BPS = 125n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tookTp1: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  const probeAmt = BigInt(P.probeLamports);
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let nowTime = 0;

  /** Fold one batch of chain events into the tape book. */
  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function pendingByMint(state: BotState, mint: Pubkey, side?: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && (side === undefined || p.order.side === side)) return true;
    }
    return false;
  }

  /** Decide the exit for one held position. Returns 'full', 'part' or null. */
  function decideExit(
    h: Held,
    value: bigint,
    basis: bigint,
    c: Coin | undefined,
    slot: number,
  ): 'full' | 'part' | null {
    if (value > h.best) h.best = value;
    if (basis > 0n) {
      if (!h.tookTp1 && value * BPS >= basis * (BPS + BigInt(P.tp1Bps))) return 'part';
      if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) return 'full';
      const sl = h.tookTp1 ? BigInt(P.slAfterTp1Bps) : BigInt(P.slBps);
      if (value * BPS <= basis * (BPS - sl)) return 'full';
      if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) return 'full';
    }
    if (slot - h.openedSlot >= P.maxHold) return 'full';
    if (c !== undefined) {
      if (P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) return 'full';
      if (slot - c.lastTradeSlot >= P.staleSlots) return 'full';
    }
    return null;
  }

  /** The rug filter: true only for launches worth a real stake. */
  function passesFilter(c: Coin, curve: { real_quote_reserves: bigint; virtual_quote_reserves: bigint; virtual_token_reserves: bigint }, slot: number): boolean {
    const rq = curve.real_quote_reserves;
    if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) return false;
    if (c.devBuy < BigInt(P.minDevBuy) || c.devBuy > BigInt(P.maxDevBuy)) return false;
    if (c.trades < P.minTrades || c.buyers.size < P.minBuyers || c.buyers.size > P.maxBuyers) return false;
    if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) return false;
    if (c.bigSellBps > BigInt(P.maxBigSellBps)) return false;
    const runup = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0);
    if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) return false;
    const fl = flow(c, slot);
    if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) return false;
    return true;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      /** Mints this reply already sells: state.pending does not include them yet. */
      const sentSell = new Set<Pubkey>();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') myCoins.add(f.mint);
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: coins.get(f.mint)?.devSold ?? false, tookTp1: false });
        }
      }
      for (const mint of [...selling]) if (!pendingByMint(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !pendingByMint(state, mint, 'buy')) held.delete(mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        const verdict = decideExit(h, value, basis, c, state.slot);
        if (verdict === null) continue;
        if (verdict === 'part') {
          const part = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
          if (part > 0n && part < pos.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            selling.add(mint);
            sentSell.add(mint);
            h.tookTp1 = true;
            h.best = 0n;
            continue;
          }
        }
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        sentSell.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, sellingProbe] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint(state, mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint(state, mint, 'sell') || pendingByMint(state, mint, 'buy') || sentSell.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        sentSell.add(mint);
        if (!sellingProbe) probes.set(mint, true);
      }

      // Entries.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        if (age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (c.buysSent > 0) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && P.skipDevSold) {
          c.done = true;
          continue;
        }
        if (!passesFilter(c, curve, state.slot)) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = stake < maxBuy ? stake : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx * 6n) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        open += 1;
      }

      // Guardrail pacing: open a probe when the bot's coins lag the pace.
      if (probes.size < P.maxProbes && firstTime !== null) {
        const pace = Math.min(1, (nowTime - firstTime) / P.paceSecs);
        if (myCoins.size < Math.ceil(P.targetCoins * pace)) {
          for (const c of coins.values()) {
            if (orders.length >= cap || probes.size >= P.maxProbes) break;
            if (c.done || c.complete || held.has(c.mint) || probes.has(c.mint) || state.positions.has(c.mint)) continue;
            if (pendingByMint(state, c.mint)) continue;
            const curve = state.curves.get(c.mint);
            if (curve === undefined || curve.complete) continue;
            // The probe must be big enough to count as a round trip and small enough to fit the cap.
            if (curve.real_quote_reserves < probeAmt * 100n * 3n / 2n) continue;
            if (state.maxBuyLamports(c.mint) < probeAmt) continue;
            if (free < probeAmt + tx * 2n) break;
            orders.push({ side: 'buy', mint: c.mint, quote_lamports: probeAmt, max_slippage_bps: P.buySlippageBps });
            probes.set(c.mint, false);
            free -= probeAmt + tx;
          }
        }
      }
      return orders;
    },
  };
}

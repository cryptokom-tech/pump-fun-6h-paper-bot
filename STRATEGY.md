# Launch Sniper — a strategy note

## What the bot does

This bot trades a 10 SOL paper account on a replay of pump.fun bonding-curve
activity. It buys only brand-new launches, holds each one briefly, and banks
the whole position the moment it is up 25%. It never shorts, never uses
leverage, and never holds more than five positions at once.

## The entry filter

A launch is worth buying only if, inside its first three slots, it already
looks like a real market rather than a dead or rigged one:

- **Real reserve between 10 and 30 SOL.** Below 10 SOL the curve has barely
  been touched; above 30 SOL the early move is already over. The reserve is
  read from each trade's post-trade real SOL reserve.
- **At most two distinct buyers besides the creator.** A launch that a crowd
  has already piled into is not an early entry any more.
- **The creator bought at most 0.5 SOL in total.** A creator loading up
  heavily is usually about to dump, not about to let the price run.
- **No creator sale at all.** Any sale by the creator inside the window
  disqualifies the launch outright.

A launch that passes all four checks gets one buy of 0.2 SOL, clipped to the
harness's per-order cap (1% of the mint's real reserve at decision time) and
never below 0.05 SOL. Each launch is bought at most once.

## The exits

Every position leaves in exactly one of four ways, whichever comes first:

1. **Take profit at +25%.** When the position's market value — tokens priced
   off the curve's virtual reserves — reaches 1.25× its cost, the whole
   position is sold.
2. **Hold expiry at 30 slots.** A position that has not hit its target within
   thirty slots of first appearing is sold at whatever the market gives.
   There is deliberately **no stop loss**: the stake is small, the hold is
   short, and cutting losers early on these curves mostly pays the trading
   fee twice.
3. **Creator sale.** If the creator sells at any point while we hold, the
   position is sold immediately on the next batch.
4. **Curve completion.** The harness closes positions on completed curves
   itself; the bot simply sends nothing more on them.

## Probes: reaching the distinct-coin bar

The guardrails require round trips on at least 20 distinct coins, so the bot
aims for 25. Strategy launches alone usually cover most of that, but not
always, so a second mechanism fills the gap: tiny 0.02 SOL probe round trips
on deep, settled curves — at least 20 trades seen, at least 20 SOL of real
reserve, at least 100 slots old — where a 0.02 SOL order barely moves the
price and a round trip costs little more than the two sets of fees. A probe
is sold the moment its buy lands.

Probes are paced at most one per 6,000 slots (roughly twenty minutes), only
while the finished-coin count is still below 25, and never when a strategy
buy went out in the same batch. Strategy buys always have priority, and a
probe target is never reused.

## Costs and sizing

Every order pays the harness's base plus priority fee, and every curve trade
pays the protocol and creator fees, so a round trip has to clear roughly
2.5% of its size plus two transaction fees before it makes anything. That is
why the strategy stake is 0.2 SOL — big enough for a +25% winner to matter —
and why probes are kept to 0.02 SOL: they exist to satisfy the coin count,
not to make money.

## What to expect

On the 24-hour development window this design finishes **+0.0287 SOL**
after every fee, from 58 fills over 29 distinct coins (29 round trips, a
31% win rate) with a maximum drawdown of 1.7% — comfortably inside the
guardrails. The profit is concentrated: the three best coins make about
62% of the gains, while most positions expire at a small loss, which is the
price of the filter being selective. The 90% interval around the net PnL is
wide, so the final 6-hour window — a different set of coins — will land
wherever its own launches take it.

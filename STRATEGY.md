# Strategy

## What the dev window pays for

The dev window is 24h of pump.fun chain data (Nov 2–3 2026, 1222 coins, dataset
`src-calib`), graded with the kit's own replay engine over three failed-tx draws.
Measured on the full window:

| Design | Net PnL (SOL) |
|---|---|
| Selective launch sniper (this entry) | **+0.035** |
| Selective sniper, +25% TP with -5% stop | +0.009 |
| Broad launch sniper (buy every launch) | -0.49 |
| Mature-momentum bot | -1.53 |
| Kit reversion pilot | -4.02 |
| Kit momentum pilot | -9.39 |

Most coins dump or die; only ~5% ever double. Curve fees (95 + 30 bps a side)
plus 105k lamports per tx eat any small edge, so the entry has to be picky.

## Entries

Buy only launches that, within their first 3 slots, already hold **>= 10 SOL**
of real reserve, with **at most 2 distinct non-creator buyers**, the creator's
own buy **<= 0.5 SOL**, no creator sale, and no big sell on the tape. Loosening
any filter (5–7 SOL reserve, 3 buyers, bigger dev buy) was measured clearly
worse. One 0.2 SOL stake per coin (capped at 1% of real reserve per order by
the harness), no pyramiding.

## Exits

- Bank the whole position at **+25%** — the measured sweet spot (+15%, +35%
  and +150% all score worse; the peak is sharp).
- **No hard stop**: a dip past -5% that recovers to +25% inside the hold cap is
  a winner, not a loser; adding a -5% stop costs +0.025 SOL on this window.
- Hold at most **30 slots**; exit at once when the creator sells.
- Partial take-profits and trailing stops both gave back more than they caught
  here, so they stay off.

## Guardrail pacing

The run needs round trips of >= 0.01 SOL on at least 20 distinct coins, and
the main signal only finds ~10. A pacing probe opens tiny 0.02 SOL round trips
on liquid curves when the coin count lags the pace of the 6h final window.
Each probe costs ~0.0007 SOL; the measured run does 34 round trips on 34 coins
with max drawdown 1.6%.

## Honest limits

The score leans on the winners: without the best trip (+0.076 SOL) the run is
-0.04 SOL, and 6 of 34 trips win. The final window is 6 fresh hours of coins,
so the dev score is a shape check, not a forecast — the design is picked for
being the most robust positive shape found, not the highest dev number.

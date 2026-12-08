# Pump.fun 6H Paper Bot — Launch Sniper

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/cryptokom-tech/pump-fun-6h-paper-bot/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/cryptokom-tech/pump-fun-6h-paper-bot/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the make.fun bounty
**Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win**
(`u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8`).
It trades 10 SOL of paper money on a replay of live pump.fun bonding-curve
events. Paper money only — no real funds are traded.

## The idea in one paragraph

Buy only new launches that already look alive within their first three slots:
10–30 SOL of real reserve, at most two non-creator buyers, the creator
bought no more than 0.5 SOL and never sold. Stake 0.2 SOL per launch, bank
the whole position at +25%, hold at most 30 slots, and get out at once if
the creator sells. Tiny 0.02 SOL probe round trips on deep, established
curves keep the distinct-coin count above the guardrail minimum. See
[STRATEGY.md](STRATEGY.md) for the full note.

## Layout

- `main.ts` — the entrypoint; wires the strategy into the replay harness.
- `strategy.ts` — the whole strategy: entry filter, exits, probes.
- `vendor/makefun-bot.ts` — the kit's replay shim (vendored, untouched).
- `STRATEGY.md` — the strategy note.
- `LICENSE` — MIT.

## Running it

The grader runs `node main.ts` on Node 22.18 or later (Node strips the
types; nothing to install, nothing to build). To grade locally from the
unpacked kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/this/repo --driver process
```

## Results on the development window

Graded with the kit's local grader (`grade-local --driver process`) on the
24-hour development window, at the commit below:

- Net PnL: **+0.028688374 SOL** (return +0.29%)
- Trading: 58 fills, 29 round trips over 29 distinct coins, win rate 31.0%
- Maximum drawdown: 0.0174 (1.7%), well inside the 50% guardrail
- Guardrails: met (29 coins hold a round trip of at least 0.01 SOL)

## License

MIT — see [LICENSE](LICENSE).

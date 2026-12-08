// Entrypoint for the pump.fun 6h paper sprint bot.
//
// The harness speaks agent-fun/replay/v2 over stdin and stdout, and the
// vendored shim owns that wire: it reads each batch, keeps the account,
// curves and pending orders current, and writes back exactly one reply per
// batch. This file only hands the shim the strategy that decides the orders.
//
// Run it the way the grader does: `node main.ts` on Node 22.18 or later.
// Diagnostics go to stderr; stdout carries replies only.

import { runBot } from './vendor/makefun-bot.ts';
import { LaunchSniper } from './strategy.ts';

const sniper = new LaunchSniper();

await runBot({
  onBatch(state, batch) {
    return sniper.onBatch(state, batch);
  },
});

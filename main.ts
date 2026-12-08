// Pump.fun 6H Paper Bot Sprint entry: a selective launch sniper with a rug filter.
// Run by the grader as `node /bot/main.ts`; the strategy lives in strategy.ts, the
// protocol in the vendored SDK shim (vendor/makefun-bot.ts, a byte-identical copy of
// the kit's sdk/ts file). The entrypoint is thin on purpose: every decision lives in
// the strategy, so the transcript that built it and the code it runs stay one story.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});

import { defineConfig } from "vitest/config";

// The cross-harness benchmark (T-318). Runs through vitest so the pty driver's
// `@xterm/headless` import resolves to the package's ESM build (vite's resolver),
// exactly as the e2e user tier does — see test/bench/run.ts for the rationale.
// Its own config + `npm run bench`, NEVER part of `npm run check` (whose
// vitest.config.ts collects only *.test.ts, not the *.bench.ts suffix here).
//
// One worker, serial: each harness cold-starts a real child in a pty and the
// runner times it, so parallelism would both skew timings and oversubscribe the
// pty scheduler. Generous timeouts cover a live model turn; retry 0 (a benchmark
// re-run would taint the numbers). Options come from BENCH_* env vars.
export default defineConfig({
  test: {
    include: ["test/bench/**/*.bench.ts"],
    exclude: ["**/node_modules/**", "**/.claude/**"],
    testTimeout: 10 * 60_000,
    hookTimeout: 60_000,
    maxWorkers: 1,
    fileParallelism: false,
    retry: 0,
  },
});

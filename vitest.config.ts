import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // default pattern + each extension's `test.ts` (PLAN L9 naming)
    include: ["**/*.test.ts", "extensions/**/test.ts"],
    exclude: ["**/node_modules/**"],
    // Native embedding (fastembed/sqlite-vec) and real child-process spawn
    // tests exceed the 5s default under full-suite parallel contention.
    testTimeout: 20000,
    hookTimeout: 20000,
    // Several suites spawn real child processes (pi children, git); on an
    // 8-core machine an unbounded fork pool oversubscribes the scheduler and
    // starves those children into timeouts. Cap workers for deterministic runs.
    maxWorkers: 3,
    minWorkers: 1,
  },
});

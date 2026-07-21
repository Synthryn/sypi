import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // default pattern + each extension's `test.ts` (PLAN L9 naming)
    include: ["**/*.test.ts", "extensions/**/test.ts"],
    // Peer-agent worktrees carry stale test copies that read the main tree's
    // files (schema-sync etc.) — never part of this checkout's suite.
    // test/e2e is the opt-in in-process board tier (T-343): its own config
    // (vitest.e2e.config.ts) + `npm run test:e2e`, never part of `npm run check`.
    exclude: ["**/node_modules/**", "**/.claude/**", "test/e2e/**"],
    // Native embedding (fastembed/sqlite-vec) and real child-process spawn
    // tests exceed the 5s default under full-suite parallel contention.
    testTimeout: 20000,
    hookTimeout: 20000,
    // Several suites spawn real child processes (pi children, git); on an
    // 8-core machine an unbounded fork pool oversubscribes the scheduler and
    // starves those children into timeouts. Cap workers for deterministic runs.
    maxWorkers: 3,
  },
});

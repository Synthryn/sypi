import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // default pattern + each extension's `test.ts` (PLAN L9 naming)
    include: ["**/*.test.ts", "extensions/**/test.ts"],
    // Peer-agent worktrees carry stale test copies that read the main tree's
    // files (schema-sync etc.) — never part of this checkout's suite.
    // packages/** is the vendored upstream tree (T-019): its suites run under
    // their own per-package configs via `npm run test:packages`, which the gate
    // runs after this one. They are excluded here only to avoid running twice.
    exclude: ["**/node_modules/**", "**/.claude/**", "packages/**"],
    // Native embedding (fastembed/sqlite-vec) and real child-process spawn
    // tests exceed the 5s default under full-suite parallel contention.
    testTimeout: 20000,
    hookTimeout: 20000,
    // Hermetic suite: Pi's ModelRuntime.create() defaults to a remote catalog
    // refresh with a 15s abort window; under parallel load that fetch starves
    // tests into 20s timeouts (anthropic-billing registration flake). Offline
    // keeps the builtin catalog and kills the network nondeterminism.
    env: { PI_OFFLINE: "1" },
    // Several suites spawn real child processes (pi children, git); on an
    // 8-core machine an unbounded fork pool oversubscribes the scheduler and
    // starves those children into timeouts. Cap workers for deterministic runs.
    maxWorkers: 3,
  },
});

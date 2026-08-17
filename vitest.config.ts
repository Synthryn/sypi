import { defineConfig } from "vitest/config";
import { gateWorkerBudget, workspaceSourceAliases } from "./vitest.base.ts";

export default defineConfig({
  resolve: {
    alias: workspaceSourceAliases(),
  },
  test: {
    setupFiles: ["./test/harness.setup.ts"],
    include: ["**/*.test.ts"],
    // Peer-agent worktrees carry stale test copies that read the main tree's
    // files (schema-sync etc.). They are never part of this checkout's suite.
    // packages/** is the vendored upstream tree: its suites run under
    // their own per-package configs via `npm run test:packages`, and
    // packages/extensions/** under `npm run test:optional-packages`, both of
    // which the gate runs beside this one. They are excluded here only to
    // avoid running twice.
    exclude: [
      "**/node_modules/**",
      "**/.claude/**",
      "packages/**",
      "test/sytui-*.test.ts",
      "test/natives-smoke.test.ts",
      "test/edit-benchmark.test.ts",
      // private benchmark workspace (gitignored): harness result trees and
      // fixture clones carry their own test suites. They are never part of this suite
      "benchmarks/**",
    ],
    // Native embedding (fastembed/sqlite-vec) and real child-process spawn
    // tests exceed the 5s default under full-suite parallel contention. The
    // gate now runs this suite beside test:packages, so the npm-pack-heavy
    // suites get the same 30s budget the package suites already use.
    testTimeout: 30000,
    // Setup/beforeAll hooks spawn the same heavy children (native loads, git,
    // package packing), so they share the test budget above rather than the
    // 10s hook floor.
    hookTimeout: 30000,
    // Hermetic suite: ModelRuntime.create() defaults to a remote catalog
    // refresh with a 15s abort window; Offline keeps the builtin catalog and
    // kills the network nondeterminism.
    // Auth storage prefers the OS credential store, which can raise a modal
    // prompt no test runner can answer, against the developer's real
    // credentials. Every run stays on the file backend.
    env: { SYPI_OFFLINE: "1", SYPI_CREDENTIAL_STORE: "file" },
    // Several suites spawn real child processes (agent children, git); an
    // unbounded fork pool oversubscribes the scheduler and starves those
    // children into timeouts. The cap is this suite's equal share of the
    // gate's machine-wide budget rather than a constant tuned to one machine.
    maxWorkers: gateWorkerBudget(),
  },
});

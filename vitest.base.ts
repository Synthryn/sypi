/** Shared Vitest base for the retained foundation test lanes. */
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

/**
 * One machine-wide worker budget for the gate's overlapped vitest suites.
 * check:tests runs up to three suites at once (the package-lane pair inside
 * test:packages plus the root suite), so a capped suite takes a share of the
 * cores instead of a constant tuned to one developer machine. Lanes default
 * to an equal third; the lane whose cpu time dominates the gate's critical
 * path may claim a larger share (a smaller divisor), because the other lanes
 * drain early and idle the cores that share would otherwise reserve. The
 * floor keeps a small machine moving; vitest still shrinks the pool to the
 * suite's file count. The parallel gate runner may provide
 * SYPI_VITEST_MAX_WORKERS for a specific CI lane when several Vitest
 * processes share a two-core runner.
 */
export function configuredVitestWorkers(defaultWorkers: number): number {
  const raw = process.env["SYPI_VITEST_MAX_WORKERS"];
  if (raw === undefined) return defaultWorkers;
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw new Error("vitest: SYPI_VITEST_MAX_WORKERS must be a positive integer");
  }
  const workers = Number(raw);
  if (!Number.isSafeInteger(workers)) {
    throw new Error("vitest: SYPI_VITEST_MAX_WORKERS is too large");
  }
  return workers;
}

export function gateWorkerBudget(share = 3): number {
  return configuredVitestWorkers(Math.max(2, Math.floor(availableParallelism() / share)));
}

export function workspaceSourceAliases(): Array<{ find: RegExp; replacement: string }> {
  return [];
}

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // Several suites drive real child processes and provider clients.
    testTimeout: 30000,
    // Auth storage prefers the OS credential store, which can raise a modal
    // prompt no test runner can answer, against the developer's real
    // credentials. Every run stays on the file backend.
    env: { SYPI_CREDENTIAL_STORE: "file" },
    reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
    silent: "passed-only",
  },
  resolve: {
    alias: workspaceSourceAliases(),
  },
});

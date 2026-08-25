/**
 * Shared vitest base for the vendored packages/ tree. Each package's
 * vitest.config.ts extends this so cross-package imports resolve to
 * workspace sources rather than to built dist/ output, and so the suites
 * share one set of runner defaults.
 */
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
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

export const workspaceSourcePaths = {
  aiIndex: fileURLToPath(new URL("./packages/ai/src/index.ts", import.meta.url)),
  aiCompat: fileURLToPath(new URL("./packages/ai/src/compat.ts", import.meta.url)),
  aiOAuth: fileURLToPath(new URL("./packages/ai/src/oauth.ts", import.meta.url)),
  aiProviders: fileURLToPath(new URL("./packages/ai/src/providers", import.meta.url)),
  agentIndex: fileURLToPath(new URL("./packages/agent/src/index.ts", import.meta.url)),
  agentNode: fileURLToPath(new URL("./packages/agent/src/node.ts", import.meta.url)),
  codingAgentIndex: fileURLToPath(new URL("./packages/coding-agent/src/index.ts", import.meta.url)),
  codingAgentExtensionApi: fileURLToPath(
    new URL("./packages/coding-agent/src/extension-api.ts", import.meta.url),
  ),
  codingAgentCredentialStore: fileURLToPath(
    new URL("./packages/coding-agent/src/core/credentials.ts", import.meta.url),
  ),
  codingAgentDiscovery: fileURLToPath(
    new URL("./packages/coding-agent/src/core/discovery/external.ts", import.meta.url),
  ),
  tuiIndex: fileURLToPath(new URL("./packages/tui/src/index.ts", import.meta.url)),
} as const;

export function workspaceSourceAliases(): Array<{ find: RegExp; replacement: string }> {
  return [
    { find: /^@synthryn\/sypi-ai$/, replacement: workspaceSourcePaths.aiIndex },
    { find: /^@synthryn\/sypi-ai\/compat$/, replacement: workspaceSourcePaths.aiCompat },
    { find: /^@synthryn\/sypi-ai\/oauth$/, replacement: workspaceSourcePaths.aiOAuth },
    {
      find: /^@synthryn\/sypi-ai\/providers\/(.+)$/,
      replacement: `${workspaceSourcePaths.aiProviders}/$1.ts`,
    },
    { find: /^@synthryn\/sypi-agent-core$/, replacement: workspaceSourcePaths.agentIndex },
    { find: /^@synthryn\/sypi-agent-core\/node$/, replacement: workspaceSourcePaths.agentNode },
    {
      find: /^@synthryn\/sypi-coding-agent$/,
      replacement: workspaceSourcePaths.codingAgentIndex,
    },
    {
      find: /^@synthryn\/sypi-coding-agent\/extension-api$/,
      replacement: workspaceSourcePaths.codingAgentExtensionApi,
    },
    {
      find: /^@synthryn\/sypi-coding-agent\/discovery$/,
      replacement: workspaceSourcePaths.codingAgentDiscovery,
    },
    {
      find: /^#sypi\/credential-store$/,
      replacement: workspaceSourcePaths.codingAgentCredentialStore,
    },
    { find: /^@synthryn\/sypi-tui$/, replacement: workspaceSourcePaths.tuiIndex },
  ];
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

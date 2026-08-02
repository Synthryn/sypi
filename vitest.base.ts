/**
 * Shared vitest base for the vendored packages/ tree. Each package's
 * vitest.config.ts extends this so cross-package imports resolve to
 * workspace sources rather than to built dist/ output, and so the suites
 * share one set of runner defaults.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export const workspaceSourcePaths = {
  aiIndex: fileURLToPath(new URL("./packages/ai/src/index.ts", import.meta.url)),
  aiCompat: fileURLToPath(new URL("./packages/ai/src/compat.ts", import.meta.url)),
  aiOAuth: fileURLToPath(new URL("./packages/ai/src/oauth.ts", import.meta.url)),
  aiProviders: fileURLToPath(new URL("./packages/ai/src/providers", import.meta.url)),
  agentIndex: fileURLToPath(new URL("./packages/agent/src/index.ts", import.meta.url)),
  codingAgentIndex: fileURLToPath(new URL("./packages/coding-agent/src/index.ts", import.meta.url)),
  codingAgentExtensionApi: fileURLToPath(
    new URL("./packages/coding-agent/src/extension-api.ts", import.meta.url),
  ),
  codingAgentCredentialStore: fileURLToPath(
    new URL("./packages/coding-agent/src/core/credentials.ts", import.meta.url),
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
    {
      find: /^@synthryn\/sypi-coding-agent$/,
      replacement: workspaceSourcePaths.codingAgentIndex,
    },
    {
      find: /^@synthryn\/sypi-coding-agent\/extension-api$/,
      replacement: workspaceSourcePaths.codingAgentExtensionApi,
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

// Published MCP servers through `sypi --acp`. They are installed apart from the workspace:
//   pnpm --dir scripts/mcp-peers install --ignore-workspace --frozen-lockfile --ignore-scripts
//   pnpm exec vitest run --config scripts/mcp-peers/vitest.config.ts
import { defineConfig } from "vitest/config";
import client from "../../apps/sypi/vitest.config.ts";

export default defineConfig({
  ...client,
  test: { ...client.test, include: ["tests/unit/sypi/acp/*.peers.ts"], exclude: [] },
});

import { defineConfig } from "vitest/config";
import { workspaceSourceAliases } from "./vitest.base.ts";

export default defineConfig({
  resolve: { alias: workspaceSourceAliases() },
  test: {
    setupFiles: ["./test/harness.setup.ts"],
    include: ["test/edit-benchmark.test.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
    env: { SYPI_OFFLINE: "1", SYPI_CREDENTIAL_STORE: "file" },
  },
});

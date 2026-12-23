import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./tests/helpers/harness.setup.ts"],
    include: ["tests/helpers/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.pnpm-store/**"],
    globals: false,
    environment: "node",
    testTimeout: 60000,
    hookTimeout: 60000,
    env: { SYPI_CREDENTIAL_STORE: "file" },
  },
});

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // A local pnpm store symlinks plugin directories: collecting it would run their tests twice.
    exclude: [...configDefaults.exclude, "**/.pnpm-store/**", ".cache/**", "dist/**"],
    testTimeout: 5000,
    hookTimeout: 10000,
    env: { SYPI_CREDENTIAL_STORE: "file" },
    reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
    silent: "passed-only",
  },
});

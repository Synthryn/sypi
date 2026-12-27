import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // A local pnpm store symlinks plugin directories: collecting it would run their tests twice.
    // The SyTUI client tests need JSX and their own setup: apps/sypi/vitest.config.ts runs them.
    exclude: [
      ...configDefaults.exclude,
      "**/.pnpm-store/**",
      ".cache/**",
      "dist/**",
      "**/tests/unit/sypi/**",
    ],
    // A runtime socket under the default macOS TMPDIR overflows the socket path limit.
    globalSetup: ["scripts/short-temp.mjs"],
    // Only a stuck test should reach these limits, however slow the machine.
    testTimeout: 60000,
    hookTimeout: 60000,
    env: { SYPI_CREDENTIAL_STORE: "file" },
    reporters: process.env["GITHUB_ACTIONS"] ? ["dot", "github-actions"] : ["dot"],
    silent: "passed-only",
  },
});

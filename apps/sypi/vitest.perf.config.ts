import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "@synthryn/sytui" } },
  test: {
    // The tests live in the repository-level tests/ folder; the process still runs from apps/sypi.
    root: fileURLToPath(new URL("../..", import.meta.url)),
    include: ["tests/unit/sypi/**/*.perf.test.{ts,tsx}"],
    environment: "node",
    // Tests write fake keys; the default macOS store would put them in the real keychain.
    env: { SYPI_CREDENTIAL_STORE: "file" },
    testTimeout: 60000,
    fileParallelism: false,
  },
});

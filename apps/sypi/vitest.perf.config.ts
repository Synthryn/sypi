import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "sytui" } },
  test: {
    // The tests live in the repository-level tests/ folder; the process still runs from apps/sypi.
    root: fileURLToPath(new URL("../..", import.meta.url)),
    include: ["tests/unit/sypi/**/*.perf.test.{ts,tsx}"],
    environment: "node",
    testTimeout: 60000,
    fileParallelism: false,
  },
});

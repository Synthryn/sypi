import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "sytui" } },
  test: {
    include: ["src/**/*.perf.test.{ts,tsx}"],
    environment: "node",
    testTimeout: 60000,
    fileParallelism: false,
  },
});

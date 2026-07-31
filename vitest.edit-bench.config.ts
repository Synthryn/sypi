import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/edit-benchmark.test.ts"],
    exclude: ["**/node_modules/**", "**/.claude/**"],
    testTimeout: 30 * 60_000,
    hookTimeout: 60_000,
    maxWorkers: 1,
    fileParallelism: false,
    retry: 0,
  },
});

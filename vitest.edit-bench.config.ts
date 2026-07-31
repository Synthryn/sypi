import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/bench/edit/**/*.bench.ts"],
    exclude: ["**/node_modules/**", "**/.claude/**"],
    testTimeout: 30 * 60_000,
    hookTimeout: 60_000,
    maxWorkers: 1,
    fileParallelism: false,
    retry: 0,
  },
});

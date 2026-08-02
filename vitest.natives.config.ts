import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/natives-smoke.test.ts"],
    testTimeout: 180_000,
    hookTimeout: 300_000,
    maxWorkers: 1,
    env: { SYPI_OFFLINE: "1" },
  },
});

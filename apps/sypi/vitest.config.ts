import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "sytui" } },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    // Timing budgets run alone (`test:perf`): under a parallel suite they measure the machine, not SyPi.
    exclude: ["src/**/*.perf.test.{ts,tsx}", "**/node_modules/**"],
    environment: "node",
    // A test must not drive the tmux or rex it happens to run in.
    setupFiles: ["src/testing/no-multiplexer.ts"],
    testTimeout: 15000,
  },
});

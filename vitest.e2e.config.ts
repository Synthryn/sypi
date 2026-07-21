import { defineConfig } from "vitest/config";

// The in-process board e2e tier (T-343). Kept in its own config so it runs ONLY
// via `npm run test:e2e` and never as part of `npm run check` (whose vitest,
// vitest.config.ts, excludes test/e2e). Boards drive a real TUI over a virtual
// terminal; a single worker keeps the shared render timing deterministic.
export default defineConfig({
  test: {
    include: ["test/e2e/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.claude/**"],
    testTimeout: 20000,
    hookTimeout: 20000,
    maxWorkers: 1,
  },
});

import { defineConfig } from "vitest/config";

// The pty user-simulation e2e tier (T-344). A real pi child is spawned in a
// pseudo-terminal, driven like a user, and asserted on the xterm-headless grid.
// Kept in its own config + `npm run test:e2e:user`, NEVER part of `npm run check`
// (whose vitest, vitest.config.ts, excludes all of test/e2e). Distinct `.spec.ts`
// suffix so neither the check tier nor the in-process board tier (T-343, which
// globs test/e2e/**/*.test.ts) ever collects these.
//
// One worker: a spawned pi cold-starts in ~4s under jiti and the tier reuses a
// single session per spec file where safe, so serial keeps timing deterministic
// and avoids oversubscribing the pty scheduler. Retry defaults to 0 (mock tier);
// the gated real-model spec opts into retry:1 at the test level.
export default defineConfig({
  test: {
    include: ["test/e2e/user/**/*.spec.ts"],
    exclude: ["**/node_modules/**", "**/.claude/**"],
    testTimeout: 90_000,
    hookTimeout: 90_000,
    maxWorkers: 1,
    fileParallelism: false,
    retry: 0,
  },
});

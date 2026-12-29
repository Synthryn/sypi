import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "@synthryn/sytui" } },
  test: {
    // The tests live in the repository-level tests/ folder; the process still runs from apps/sypi.
    root: fileURLToPath(new URL("../..", import.meta.url)),
    include: ["tests/unit/sypi/**/*.test.{ts,tsx}"],
    // Timing budgets run alone (`test:perf`): under a parallel suite they measure the machine, not SyPi.
    exclude: ["tests/unit/sypi/**/*.perf.test.{ts,tsx}", "**/node_modules/**"],
    environment: "node",
    // A runtime socket under the default macOS TMPDIR overflows the socket path limit.
    globalSetup: ["scripts/short-temp.mjs"],
    // Tests write fake keys; the default macOS store would put them in the real keychain.
    // The icon tier follows the locale; views are asserted with their unicode glyphs. They are
    // asserted in colour too: an inherited NO_COLOR adds brackets and selection marks.
    env: { SYPI_CREDENTIAL_STORE: "file", LC_ALL: "en_US.UTF-8", NO_COLOR: "" },
    // A test must not drive the tmux or rex it happens to run in.
    setupFiles: [
      "tests/unit/sypi/testing/own-home.ts",
      "tests/unit/sypi/testing/no-multiplexer.ts",
      "tests/unit/sypi/testing/no-clipboard.ts",
      // A React development warning fails the test that caused it.
      "tests/unit/sypi/testing/fail-on-console.ts",
    ],
    // Only a stuck test should reach these limits, however slow the machine.
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});

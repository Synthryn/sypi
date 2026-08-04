import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "../../vitest.base.ts";

/**
 * Default agent home for a run. Listing sessions and loading extensions both
 * write derived state under the agent home, and a suite that leaves it unset
 * writes into the developer's real one. Tests that need their own still set it.
 */
const agentDir = mkdtempSync(join(tmpdir(), "sypi-vitest-agent-"));

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/package-harness.setup.ts", "../../test/harness.setup.ts"],
      // Tests run offline by default; opt in with allowNetwork() from test/test-network-env.ts.
      env: {
        SYPI_CODING_AGENT_DIR: agentDir,
        SYPI_OFFLINE: "1",
        NO_COLOR: "",
        TERM: "xterm-256color",
      },
      unstubEnvs: true,
      // Cap the fork pool (vitest 4 defaults to `forks`, so poolOptions.threads
      // would be ignored). Unbounded workers oversubscribe the scheduler and
      // starve the real PTY children and timing-sensitive suites (responsive-tui,
      // checkpoint lifecycle) that this suite drives. 8 on a 10-core machine
      // leaves headroom for child processes while still saturating the suite.
      maxWorkers: 8,
      minWorkers: 2,
      server: {
        deps: {
          external: [/@silvia-odwyer\/photon-node/],
        },
      },
    },
  }),
);

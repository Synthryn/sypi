import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig, { gateWorkerBudget } from "../../vitest.base.ts";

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
      // PTY/CLI tests (auth-models-command, session-id-readonly, the artifact
      // parity suites) spawn real child CLIs; the gate runs this suite beside
      // test + test:optional-packages, so the 30s base budget can starve them.
      // 60s matches the npm-pack spawn bound used by the artifact hooks.
      testTimeout: 60000,
      // beforeAll hooks here run real child work (npm pack, model-server
      // boot) that the 10s default hook timeout can starve under full-suite
      // contention; the artifact suites' own npm-pack spawn is bounded at 60s,
      // so hooks get that same budget instead of the 30s test timeout.
      hookTimeout: 60000,
      // Cap the fork pool (vitest 4 defaults to `forks`, so poolOptions.threads
      // would be ignored). Unbounded workers oversubscribe the scheduler and
      // starve the real PTY children and timing-sensitive suites (responsive-tui,
      // checkpoint lifecycle) that this suite drives. The cap is this suite's
      // equal share of the gate's machine-wide budget, leaving headroom for
      // the suites the gate overlaps with this one and their child processes.
      maxWorkers: gateWorkerBudget(),
      minWorkers: 2,
      server: {
        deps: {
          external: [/@silvia-odwyer\/photon-node/],
        },
      },
    },
  }),
);

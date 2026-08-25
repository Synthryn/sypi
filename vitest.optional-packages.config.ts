import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import base, { configuredVitestWorkers } from "./vitest.base.ts";

/**
 * Default agent home for a run. Extension entry modules may seed state at
 * import time (sypi-skills seeds its bundled SKILL.md), and a suite that
 * leaves the root unset writes into the developer's real one. Mirrors
 * packages/coding-agent/vitest.config.ts; harness instances still point the
 * env at their own temp roots during test bodies.
 */
const agentDir = mkdtempSync(join(tmpdir(), "sypi-vitest-ext-"));
const workerBudget = configuredVitestWorkers(3);

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["packages/extensions/**/*.test.ts", "packages/extensions/**/test.ts"],
      // Scaffold material, not suites: the create-extension skill's template
      // test.ts is copied into user projects and imports a harness path that
      // only resolves from inside the checkout.
      exclude: ["**/node_modules/**", "**/dist/**", "**/skills/**"],
      env: {
        SYPI_CODING_AGENT_DIR: agentDir,
      },
      // Extensions suites run real child processes (checkpoint hosts, git);
      // cap the fork pool so they are not starved under full-gate contention.
      maxWorkers: workerBudget,
      minWorkers: 1,
    },
  }),
);

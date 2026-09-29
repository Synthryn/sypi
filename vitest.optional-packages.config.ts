import { defineConfig, mergeConfig } from "vitest/config";
import base, { configuredVitestWorkers } from "./vitest.base.ts";

const workerBudget = configuredVitestWorkers(3);

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["packages/extensions/**/*.test.ts", "packages/extensions/**/test.ts"],
      setupFiles: [
        "./packages/coding-agent/test/package-harness.setup.ts",
        "./test/harness.setup.ts",
      ],
      // Scaffold material, not suites: the create-extension skill's template
      // test.ts is copied into user projects and imports a harness path that
      // only resolves from inside the checkout.
      exclude: ["**/node_modules/**", "**/dist/**", "**/skills/**"],
      // Extensions suites run real child processes (checkpoint hosts, git);
      // cap the fork pool so they are not starved under full-gate contention.
      maxWorkers: workerBudget,
      minWorkers: 1,
    },
  }),
);

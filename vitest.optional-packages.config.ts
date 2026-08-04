import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.base.ts";

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["packages/extensions/**/*.test.ts", "packages/extensions/**/test.ts"],
      exclude: ["**/node_modules/**", "**/dist/**"],
      // Extensions suites run real child processes (checkpoint hosts, git);
      // cap the fork pool so they are not starved under full-gate contention.
      maxWorkers: 3,
      minWorkers: 1,
    },
  }),
);

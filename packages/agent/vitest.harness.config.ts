/**
 * The harness suite is a second entry point over the same package, so it takes
 * the shared runner defaults and workspace source aliases and adds only its own
 * file selection and coverage scope.
 */
import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "../../vitest.base.ts";

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      include: ["test/harness/**/*.test.ts"],
      coverage: {
        provider: "v8",
        all: true,
        include: ["src/harness/**/*.ts", "src/agent.ts", "src/agent-loop.ts"],
        exclude: ["src/**/*.d.ts"],
        reporter: ["text", "html", "lcov"],
        reportsDirectory: "coverage/harness",
      },
    },
  }),
);

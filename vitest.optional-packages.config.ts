import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.base.ts";

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["packages/extensions/**/*.test.ts", "packages/extensions/**/test.ts"],
      exclude: ["**/node_modules/**", "**/dist/**"],
    },
  }),
);

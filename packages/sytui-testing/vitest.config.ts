import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(),
    testTimeout: 30_000,
  },
});

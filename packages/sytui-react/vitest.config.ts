import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { sytuiVitestTestDefaults } from "../sytui-vitest.ts";

export default defineConfig({
  test: {
    ...sytuiVitestTestDefaults(),
  },
  resolve: {
    alias: {
      "@sytui/core": fileURLToPath(new URL("../sytui-core/src/index.ts", import.meta.url)),
      "@sytui/jsx": fileURLToPath(new URL("../sytui-jsx/src/index.ts", import.meta.url)),
      "@sytui/spec": fileURLToPath(new URL("../sytui-spec/src/index.ts", import.meta.url)),
      "@sytui/vue": fileURLToPath(new URL("../sytui-vue/src/index.ts", import.meta.url)),
    },
  },
});

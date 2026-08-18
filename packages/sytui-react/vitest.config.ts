import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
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

import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
  resolve: {
    alias: {
      "@sytui/core": fileURLToPath(new URL("../sytui-core/src/index.ts", import.meta.url)),
      "@sytui/jsx": fileURLToPath(new URL("../sytui-jsx/src/index.ts", import.meta.url)),
      "@sytui/spec": fileURLToPath(new URL("../sytui-spec/src/index.ts", import.meta.url)),
    },
  },
});

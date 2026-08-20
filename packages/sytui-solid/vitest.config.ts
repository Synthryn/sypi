import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    server: {
      deps: {
        inline: ["solid-js", "solid-js/universal"],
      },
    },
  },
  resolve: {
    conditions: ["browser"],
    alias: {
      "solid-js/universal": fileURLToPath(
        new URL("../../node_modules/solid-js/universal/dist/universal.js", import.meta.url),
      ),
      "solid-js": fileURLToPath(
        new URL("../../node_modules/solid-js/dist/solid.js", import.meta.url),
      ),
      "@sytui/core": fileURLToPath(new URL("../sytui-core/src/index.ts", import.meta.url)),
      "@sytui/jsx": fileURLToPath(new URL("../sytui-jsx/src/index.ts", import.meta.url)),
      "@sytui/spec": fileURLToPath(new URL("../sytui-spec/src/index.ts", import.meta.url)),
    },
  },
  ssr: {
    noExternal: ["solid-js"],
    resolve: {
      conditions: ["browser", "development"],
    },
  },
});

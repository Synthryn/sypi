import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@sytui/testing": new URL("../../packages/sytui-testing/dist/index.js", import.meta.url)
        .pathname,
      "@sytui/ui": new URL("../../packages/sytui-ui/dist/index.js", import.meta.url).pathname,
      "sytui/ui": new URL("../../packages/sytui/dist/ui.js", import.meta.url).pathname,
      sytui: new URL("../../packages/sytui/dist/index.js", import.meta.url).pathname,
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
});

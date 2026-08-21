import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      sytui: new URL("../../packages/sytui/dist/index.js", import.meta.url).pathname,
      "@sytui/controllers": new URL(
        "../../packages/sytui-controllers/dist/index.js",
        import.meta.url,
      ).pathname,
      "@sytui/core": new URL("../../packages/sytui-core/dist/index.js", import.meta.url).pathname,
      "@sytui/host-node": new URL("../../packages/sytui-host-node/dist/index.js", import.meta.url)
        .pathname,
      "@sytui/primitives": new URL("../../packages/sytui-primitives/dist/index.js", import.meta.url)
        .pathname,
      "@sytui/testing": new URL("../../packages/sytui-testing/dist/index.js", import.meta.url)
        .pathname,
      "@sytui/ui": new URL("../../packages/sytui-ui/dist/index.js", import.meta.url).pathname,
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
});

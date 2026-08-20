import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@sytui/testing": new URL("../../packages/sytui-testing/dist/index.js", import.meta.url)
        .pathname,
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
});

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
  resolve: {
    alias: [
      {
        find: /^@sytui\/core$/u,
        replacement: fileURLToPath(new URL("../sytui-core/src/index.ts", import.meta.url)),
      },
      {
        find: /^@sytui\/spec$/u,
        replacement: fileURLToPath(new URL("../sytui-spec/src/index.ts", import.meta.url)),
      },
    ],
  },
});

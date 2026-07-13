import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // default pattern + each extension's `test.ts` (PLAN L9 naming)
    include: ["**/*.test.ts", "extensions/**/test.ts"],
    exclude: ["**/node_modules/**"],
  },
});

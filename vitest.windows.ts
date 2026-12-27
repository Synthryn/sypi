// The Windows run: `tests/windows/` and the runtime, protocol and client unit tests. The app and
// its tests (apps/sypi, plugins) are out until SyTUI publishes a Windows binary.
import { existsSync } from "node:fs";
import { defineConfig, mergeConfig } from "vitest/config";
import { POSIX_ONLY } from "./tests/windows/posix-only.ts";
import base from "./vitest.base.ts";

const missing = Object.keys(POSIX_ONLY).filter((file) => !existsSync(file));
if (missing.length > 0) throw new Error(`no such test to leave out: ${missing.join(", ")}`);

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["tests/windows/**/*.test.ts", "tests/unit/{runtime,protocol,client}/**/*.test.ts"],
      exclude: Object.keys(POSIX_ONLY),
    },
  }),
);

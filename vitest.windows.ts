// The Windows run: `tests/windows/` and the runtime, protocol and client unit tests. The app and
// its tests (apps/sypi, plugins) are out until SyTUI publishes a Windows binary.
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { defineConfig, mergeConfig } from "vitest/config";
import { POSIX_ONLY } from "./tests/windows/posix-only.ts";
import base from "./vitest.base.ts";

const missing = Object.keys(POSIX_ONLY).filter((file) => !existsSync(file));
if (missing.length > 0) throw new Error(`no such test to leave out: ${missing.join(", ")}`);

// The hosted machine's TEMP is a short name (`RUNNER~1`), and tests compare paths they build from it
// with the long names SyPi reports. `tests/windows/paths.test.ts` covers the other spellings.
const temporary = realpathSync.native(tmpdir());
process.env["TEMP"] = temporary;
process.env["TMP"] = temporary;

export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["tests/windows/**/*.test.ts", "tests/unit/{runtime,protocol,client}/**/*.test.ts"],
      exclude: Object.keys(POSIX_ONLY),
    },
  }),
);

// The Windows run of the plugins tests/windows/plugins.ts expects to work. Their application tests
// read the built package: run `node scripts/prepare-plugin-tests.mjs` first.
import { existsSync, readdirSync } from "node:fs";
import { defineConfig, mergeConfig } from "vitest/config";
import { useLongTemp } from "./tests/windows/long-temp.ts";
import { SHOULD_WORK, UNKNOWN, WILL_NOT_WORK } from "./tests/windows/plugins.ts";
import base from "./vitest.base.ts";

const listed = [...SHOULD_WORK, ...Object.keys(WILL_NOT_WORK), ...Object.keys(UNKNOWN)].toSorted();
const shipped = readdirSync("plugins")
  .filter((id) => existsSync(`plugins/${id}/sypi-plugin.json`))
  .toSorted();
if (listed.join() !== shipped.join()) {
  throw new Error("tests/windows/plugins.ts must list every plugin exactly once");
}

// A plugin with no test would pass without having run anything.
const untested = SHOULD_WORK.filter(
  (id) =>
    !existsSync(`plugins/${id}/test`) ||
    !readdirSync(`plugins/${id}/test`).some((file) => file.endsWith(".test.ts")),
);
if (SHOULD_WORK.length === 0 || untested.length > 0) {
  throw new Error(`no tests to run for: ${untested.join(", ") || "any plugin"}`);
}
useLongTemp();

export default mergeConfig(
  base,
  defineConfig({
    test: { include: SHOULD_WORK.map((id) => `plugins/${id}/test/**/*.test.ts`) },
  }),
);

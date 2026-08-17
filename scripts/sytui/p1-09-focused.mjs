#!/usr/bin/env node

import { spawnSync } from "node:child_process";

const suites = [
  ["packages/sytui-jsx", "test/jsx-runtime.test.ts"],
  ["packages/sytui-controllers", "test/controllers.test.ts"],
];

for (const [root, test] of suites) {
  const result = spawnSync(
    process.execPath,
    ["node_modules/vitest/vitest.mjs", "run", "--root", root, "--config", "vitest.config.ts", test],
    { encoding: "utf8" },
  );
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.error !== undefined || result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}

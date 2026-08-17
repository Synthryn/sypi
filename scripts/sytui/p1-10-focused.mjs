#!/usr/bin/env node

import { spawnSync } from "node:child_process";

const commands = [
  [
    process.execPath,
    "node_modules/vitest/vitest.mjs",
    "run",
    "--root",
    "packages/sytui-testing",
    "--config",
    "vitest.config.ts",
    "test/benchmark.test.ts",
  ],
  [process.execPath, "benchmarks/sytui/run.mjs", "--focused"],
];

for (const [executable, ...args] of commands) {
  const result = spawnSync(executable, args, { encoding: "utf8", stdio: "inherit" });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

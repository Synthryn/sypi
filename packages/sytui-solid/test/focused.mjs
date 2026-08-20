#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../../..");
const commands = [
  ["npm", "--prefix", "packages/sytui-spec", "run", "build"],
  ["npm", "--prefix", "packages/sytui-core", "run", "build"],
  ["npm", "--prefix", "packages/sytui-controllers", "run", "build"],
  ["npm", "--prefix", "packages/sytui-jsx", "run", "build"],
  ["npm", "--prefix", "packages/sytui-solid", "run", "build"],
  ["npm", "--prefix", "packages/sytui-solid", "run", "test"],
  [process.execPath, "packages/sytui-solid/test/node-runtime.mjs", "server-rejected"],
  [
    process.execPath,
    "--conditions=browser",
    "packages/sytui-solid/test/node-runtime.mjs",
    "reactive",
  ],
];

for (const [executable, ...args] of commands) {
  const result = spawnSync(executable, args, {
    cwd: repoRoot,
    shell: process.platform === "win32" && executable === "npm",
    stdio: "inherit",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

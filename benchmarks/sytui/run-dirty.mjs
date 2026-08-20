#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
const script = join(root, "benchmarks", "sytui", "run-dirty.ts");
const result = spawnSync(process.execPath, [tsx, script, ...process.argv.slice(2)], {
  encoding: "utf8",
  stdio: "inherit",
});
if (result.error !== undefined) throw result.error;
process.exitCode = result.status ?? 1;

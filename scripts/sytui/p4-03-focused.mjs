#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const REPORT_DIRECTORY =
  process.env.SYTUI_SECURITY_REPORT_DIR ??
  (process.env.SYTUI_CONTROL_ROOT === undefined
    ? null
    : join(process.env.SYTUI_CONTROL_ROOT, "artifacts", "P4-03"));
const SUITES = Object.freeze([["packages/sytui-testing", "test/security-seeds.test.ts"]]);

function run(executable, args) {
  const result = spawnSync(executable, args, { cwd: ROOT, encoding: "utf8" });
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  if (result.error !== undefined || result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return false;
  }
  return true;
}

let passed = true;
for (const [root, test] of SUITES) {
  passed =
    run(process.execPath, [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      root,
      "--config",
      "vitest.config.ts",
      test,
    ]) && passed;
  if (!passed) break;
}

if (passed) passed = run(process.execPath, ["--test", "scripts/sytui/check-security.test.mjs"]);

if (passed) {
  const args = ["scripts/sytui/check-security.mjs"];
  if (REPORT_DIRECTORY !== null) args.push("--report-dir", REPORT_DIRECTORY);
  passed = run(process.execPath, args);
}

if (!passed) process.exitCode = 1;

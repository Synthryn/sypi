#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const ROOT = join(import.meta.dirname, "../..");

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  if (result.error !== undefined || result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return false;
  }
  return true;
}

let passed = run(["--test", "scripts/sytui/p4-02.test.mjs"]);
if (passed) {
  const output = mkdtempSync(join(tmpdir(), "sytui-p4-02-focused-"));
  try {
    passed = run(["scripts/sytui/p4-02-artifacts.mjs", "--output", output]);
    if (passed) {
      const report = JSON.parse(readFileSync(join(output, "tier-bcd-report.json"), "utf8"));
      const witnessLock = JSON.parse(readFileSync(join(output, "witness-lock.json"), "utf8"));
      const failureLog = JSON.parse(
        readFileSync(join(output, "scheduled-failure-log.json"), "utf8"),
      );
      passed =
        report.ticket === "P4-02" &&
        report.claims.physicalRouteClaims === 0 &&
        report.claims.supportedCells === 0 &&
        witnessLock.witnesses.every((witness) => witness.testOnly === true) &&
        failureLog.failures.length === 0;
      if (!passed) process.stderr.write("p4-02: focused artifact gate made an unsupported claim\n");
    }
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
}

if (!passed) process.exitCode = 1;

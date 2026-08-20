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
        failureLog.failures.length === 0 &&
        failureLog.status === "blocked" &&
        failureLog.blockers.length === report.release.totalTargets &&
        failureLog.capabilityDisables.length === report.release.totalTargets;
      if (!passed) process.stderr.write("p4-02: focused artifact gate made an unsupported claim\n");
      if (passed) {
        for (const schedule of [
          "nightly-parser-fuzz",
          "nightly-adversarial",
          "weekly-parser-fuzz",
          "weekly-adversarial",
          "weekly-release-lab",
        ]) {
          const scheduleOutput = join(output, schedule);
          passed = run([
            "benchmarks/sytui/tier-bcd-lab.mjs",
            "--schedule",
            schedule,
            "--output",
            scheduleOutput,
          ]);
          if (!passed) break;
          const receipt = JSON.parse(
            readFileSync(join(scheduleOutput, "scheduled-failure-log.json"), "utf8"),
          );
          const runReceipt = receipt.runs.find((candidate) => candidate.id === schedule);
          if (runReceipt === undefined || !["passed", "blocked"].includes(runReceipt.status)) {
            passed = false;
            break;
          }
        }
      }
    }
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
}

if (!passed) process.exitCode = 1;

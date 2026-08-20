#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  loadTierBcdLab,
  validateTierBcdLab,
  verifySelectedScheduleReceipt,
} from "../../benchmarks/sytui/tier-bcd-lab.mjs";

const ROOT = join(import.meta.dirname, "../..");

function run(args, allowedStatuses = [0]) {
  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  if (result.error !== undefined || !allowedStatuses.includes(result.status)) {
    process.exitCode = result.status ?? 1;
    return { passed: false, status: result.status };
  }
  return { passed: true, status: result.status };
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function expectedCapability(blocker, scheduleId) {
  if (typeof blocker.targetId === "string") return `route:${blocker.targetId}`;
  if (typeof blocker.caseId === "string") return `schedule:${scheduleId}:${blocker.caseId}`;
  if (blocker.id === `schedule-provenance:${scheduleId}`)
    return `schedule:${scheduleId}:provenance`;
  if (blocker.id === `release-executor:${scheduleId}`) return `schedule:${scheduleId}:executor`;
  return null;
}

function expectedFailureCapability(failure, scheduleId) {
  return typeof failure.id === "string" ? `schedule:${scheduleId}:${failure.id}` : null;
}

function validateRunReceipt(receipt, schedule, validated) {
  verifySelectedScheduleReceipt(receipt, schedule, validated);
  const runReceipt = receipt.runs[0];
  const expectedExitCode =
    runReceipt.status === "passed" ? 0 : runReceipt.status === "failed" ? 1 : 2;
  if (runReceipt.exitCode !== expectedExitCode)
    throw new Error(`schedule ${schedule.id} exit code is stale`);
  if (receipt.status !== runReceipt.status || receipt.failClosed !== true) {
    throw new Error(`schedule ${schedule.id} receipt is not fail-closed`);
  }
  if (!["passed", "failed", "blocked"].includes(runReceipt.status)) {
    throw new Error(`schedule ${schedule.id} has an unknown status`);
  }
  if (runReceipt.status !== "passed" && runReceipt.nextCommand === "none") {
    throw new Error(`schedule ${schedule.id} suppressed its recovery command`);
  }
  if (runReceipt.status !== "passed" && runReceipt.capabilityDisables.length === 0) {
    throw new Error(`schedule ${schedule.id} did not disable its failed capability`);
  }
  const disableKeys = new Set();
  for (const failure of runReceipt.failures) {
    const capability = expectedFailureCapability(failure, schedule.id);
    if (capability === null) throw new Error(`schedule ${schedule.id} has an unmapped failure`);
    const matches = runReceipt.capabilityDisables.filter(
      (disable) => disable.capability === capability && disable.status === "disabled",
    );
    if (matches.length !== 1) {
      throw new Error(`schedule ${schedule.id} has an unmapped failure disable`);
    }
    disableKeys.add(capability);
  }
  for (const blocker of runReceipt.blockers) {
    const capability = expectedCapability(blocker, schedule.id);
    if (capability === null) throw new Error(`schedule ${schedule.id} has an unmapped blocker`);
    const matches = runReceipt.capabilityDisables.filter(
      (disable) => disable.capability === capability && disable.status === "disabled",
    );
    if (matches.length !== 1) {
      throw new Error(`schedule ${schedule.id} has an unmapped capability disable`);
    }
    disableKeys.add(capability);
  }
  const actualKeys = runReceipt.capabilityDisables.map((disable) => disable.capability);
  if (new Set(actualKeys).size !== actualKeys.length || actualKeys.length !== disableKeys.size) {
    throw new Error(`schedule ${schedule.id} has extra or duplicate capability disables`);
  }
  return runReceipt;
}

let passed = run(["--test", "scripts/sytui/p4-02.test.mjs"]);
if (passed.passed) {
  const output = mkdtempSync(join(tmpdir(), "sytui-p4-02-focused-"));
  try {
    const lab = loadTierBcdLab();
    const validated = validateTierBcdLab(lab);
    passed = run(["scripts/sytui/p4-02-artifacts.mjs", "--output", output]);
    if (passed.passed) {
      const report = JSON.parse(readFileSync(join(output, "tier-bcd-report.json"), "utf8"));
      const witnessLock = JSON.parse(readFileSync(join(output, "witness-lock.json"), "utf8"));
      const failureLog = JSON.parse(
        readFileSync(join(output, "scheduled-failure-log.json"), "utf8"),
      );
      const scheduleIds = validated.schedules.map((schedule) => schedule.id);
      const reportIds = report.schedules.map((schedule) => schedule.id);
      const failureLogIds = failureLog.runs.map((runReceipt) => runReceipt.id);
      const artifactPassed = {
        passed:
          report.ticket === "P4-02" &&
          report.claims.physicalRouteClaims === 0 &&
          report.claims.supportedCells === 0 &&
          report.release.targets.length === report.release.totalTargets &&
          report.release.targets.every((target) => target.status === "conditional") &&
          witnessLock.witnesses.length > 0 &&
          witnessLock.witnesses.every((witness) => witness.testOnly === true) &&
          sameJson(
            reportIds.toSorted((left, right) => left.localeCompare(right)),
            scheduleIds.toSorted((left, right) => left.localeCompare(right)),
          ) &&
          sameJson(
            failureLogIds.toSorted((left, right) => left.localeCompare(right)),
            scheduleIds.toSorted((left, right) => left.localeCompare(right)),
          ) &&
          failureLog.failClosed === true &&
          ["failed", "blocked"].includes(failureLog.status),
        status: 1,
      };
      if (!artifactPassed.passed)
        process.stderr.write("p4-02: focused artifact gate made an unsupported claim\n");
      if (artifactPassed.passed) {
        let scheduleFailure = null;
        for (const schedule of validated.schedules) {
          const scheduleOutput = join(output, schedule.id);
          const scheduleResult = run(
            [
              "benchmarks/sytui/tier-bcd-lab.mjs",
              "--schedule",
              schedule.id,
              "--output",
              scheduleOutput,
            ],
            [0, 1, 2],
          );
          if (!scheduleResult.passed && ![1, 2].includes(scheduleResult.status)) {
            scheduleFailure ??= scheduleResult;
            continue;
          }
          let receipt;
          try {
            receipt = JSON.parse(
              readFileSync(join(scheduleOutput, "scheduled-failure-log.json"), "utf8"),
            );
          } catch (error) {
            process.stderr.write(
              `p4-02: schedule ${schedule.id} did not persist a receipt: ${
                error instanceof Error ? error.message : String(error)
              }\n`,
            );
            scheduleFailure ??= { passed: false, status: 1 };
            continue;
          }
          try {
            const runReceipt = validateRunReceipt(receipt, schedule, validated);
            if (scheduleResult.status !== runReceipt.exitCode) {
              throw new Error(`schedule ${schedule.id} process status disagrees with receipt`);
            }
            if (runReceipt.status !== "passed") {
              scheduleFailure ??= { passed: false, status: runReceipt.exitCode };
            }
          } catch (error) {
            process.stderr.write(
              `p4-02: ${error instanceof Error ? error.message : String(error)}\n`,
            );
            scheduleFailure ??= { passed: false, status: 1 };
          }
        }
        passed = scheduleFailure ?? { passed: true, status: 0 };
      } else {
        passed = artifactPassed;
      }
    }
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
}

if (!passed.passed) process.exitCode = passed.status ?? 1;

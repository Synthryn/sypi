#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const ROOT = join(import.meta.dirname, "../..");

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

let passed = run(process.execPath, [
  "node_modules/vitest/vitest.mjs",
  "run",
  "--root",
  "packages/sytui-testing",
  "--config",
  "vitest.config.ts",
  "test/dirty-equivalence.test.ts",
]);

if (passed) passed = run(process.execPath, ["scripts/sytui/build-packages.mjs"]);

if (passed) {
  const output = mkdtempSync(join(tmpdir(), "sytui-p4-05-focused-"));
  try {
    passed = run(process.execPath, ["scripts/sytui/p4-05-artifacts.mjs", "--", "--output", output]);
    if (passed) {
      const equivalence = JSON.parse(
        readFileSync(join(output, "dirty-equivalence-report.json"), "utf8"),
      );
      const value = JSON.parse(readFileSync(join(output, "value-gate-results.json"), "utf8"));
      const equivalenceBytes = readFileSync(join(output, "dirty-equivalence-report.json"));
      const equivalenceBindingFields = [
        "artifactHash",
        "implementationCommit",
        "profileId",
        "routeHash",
        "semanticHash",
        "semanticInputsHash",
      ];
      const valueBindingFields = [...equivalenceBindingFields, "implementationHash"];
      passed =
        equivalence.transitionCount === 1_000_000 &&
        equivalence.generated.mismatches === 0 &&
        equivalence.implementationBound === false &&
        value.implementationBound === false &&
        equivalence.unavailablePaths.length === 5 &&
        equivalenceBindingFields.every(
          (field) => Object.hasOwn(equivalence, field) && Object.hasOwn(value, field),
        ) &&
        valueBindingFields.every((field) => value[field] === null) &&
        equivalenceBindingFields.every((field) => equivalence[field] === null) &&
        value.equivalenceHash === createHash("sha256").update(equivalenceBytes).digest("hex") &&
        value.admitDirtyWork === false &&
        value.runtime.dedicatedHost === false &&
        value.runtime.timingGate === false &&
        value.common.length === 0;
      if (!passed) process.stderr.write("p4-05: focused artifact gate did not fail closed\n");
    }
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
}

if (!passed) process.exitCode = 1;

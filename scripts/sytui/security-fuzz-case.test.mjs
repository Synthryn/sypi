import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = resolve(ROOT, "scripts/sytui/security-fuzz-case.mjs");

function run(args = []) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

void test("executes the deterministic parser fuzz corpus against the production boundary", () => {
  const report = run();

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.contractRevision, "sytui.parser-fuzz:0.1");
  assert.equal(report.status, "passed");
  assert.equal(report.corpusSize, 23);
  assert.equal(report.runner.network, false);
  assert.equal(report.runner.credentials, false);
  assert.match(report.fixtureDigest, /^[a-f0-9]{64}$/u);
  assert.match(report.implementationDigest, /^[a-f0-9]{64}$/u);
  assert.match(report.runner.environmentPolicyDigest, /^[a-f0-9]{64}$/u);
  assert.ok(report.executions.every((execution) => execution.status === "passed"));
  assert.ok(
    report.executions.every(
      (execution) =>
        execution.match === true &&
        /^[a-f0-9]{64}$/u.test(execution.inputDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.implementationDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.executionDigest) &&
        execution.execution.outputWithinBound === true &&
        execution.execution.timedOut === false,
    ),
  );
});

void test("runs one split or malformed case without executing unrelated cases", () => {
  const result = run(["--case-id", "invalid-escape-final"]);
  const repeat = run(["--case-id", "invalid-escape-final"]);

  assert.equal(result.caseId, "invalid-escape-final");
  assert.deepEqual(result.observed, {
    outcome: "rejected",
    eventTypes: ["error"],
    errorCodes: ["SYTUI_INPUT_MALFORMED_CONTROL"],
    finalState: "ground",
  });
  assert.equal(result.execution.id, "invalid-escape-final");
  assert.equal(result.execution.status, "passed");
  assert.deepEqual(
    {
      expected: result.expected,
      observed: result.observed,
      inputDigest: result.execution.inputDigest,
      implementationDigest: result.execution.implementationDigest,
      executionDigest: result.execution.executionDigest,
    },
    {
      expected: repeat.expected,
      observed: repeat.observed,
      inputDigest: repeat.execution.inputDigest,
      implementationDigest: repeat.execution.implementationDigest,
      executionDigest: repeat.execution.executionDigest,
    },
  );
});

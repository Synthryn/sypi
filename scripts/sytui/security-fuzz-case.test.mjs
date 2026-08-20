import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolve } from "node:path";

import { enumerateByteSplits, runBoundedProcess, runFuzzCorpus } from "./security-fuzz-case.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = resolve(ROOT, "scripts/sytui/security-fuzz-case.mjs");
const FIXTURE = resolve(ROOT, "packages/sytui-testing/test/fixtures/tier-c-fuzz-cases.json");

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
  assert.match(report.runner.environmentDigest, /^[a-f0-9]{64}$/u);
  assert.match(report.runner.environmentPolicyDigest, /^[a-f0-9]{64}$/u);
  assert.deepEqual(report.runner.environmentKeys, [
    "SYPI_CREDENTIALS_DISABLED",
    "SYPI_NETWORK_DISABLED",
    "TZ",
  ]);
  assert.ok(report.executions.every((execution) => execution.status === "passed"));
  assert.ok(
    report.executions.every(
      (execution) =>
        execution.match === true &&
        /^[a-f0-9]{64}$/u.test(execution.inputDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.implementationDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.executionDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.execution.environmentDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.execution.environmentPolicyDigest) &&
        execution.execution.environmentPolicy.schemaVersion === 1 &&
        execution.execution.outputWithinBound === true &&
        execution.execution.timedOut === false,
    ),
  );
});

void test("retains bounded environment and digest evidence when the parser child fails", () => {
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));
  fixture.seeds.push({
    id: "invalid-child-configuration",
    bytes: [97],
    options: { limits: { maxEventsPerFeed: 1 } },
    expected: {
      outcome: "accepted",
      eventTypes: ["text"],
      errorCodes: [],
      finalState: "ground",
    },
  });

  const report = runFuzzCorpus(fixture, "invalid-child-configuration");
  assert.equal(report.status, "blocked");
  assert.equal(report.executions.length, 1);
  const execution = report.executions[0];
  assert.equal(execution.status, "blocked");
  assert.equal(execution.match, false);
  assert.equal(execution.execution.outputWithinBound, false);
  assert.equal(execution.execution.exitCode, 1);
  assert.match(execution.execution.stderr, /InputParserConfigurationError/u);
  assert.deepEqual(execution.execution.environmentPolicy, report.runner.environmentPolicy);
  assert.equal(execution.execution.environmentPolicyDigest, report.runner.environmentPolicyDigest);
  assert.deepEqual(execution.execution.environmentKeys, report.runner.environmentKeys);
  assert.equal(execution.execution.environmentDigest, report.runner.environmentDigest);
  assert.match(execution.inputDigest, /^[a-f0-9]{64}$/u);
  assert.match(execution.implementationDigest, /^[a-f0-9]{64}$/u);
  assert.match(execution.executionDigest, /^[a-f0-9]{64}$/u);
  assert.doesNotMatch(JSON.stringify(execution), /must-not-cross-boundary/u);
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

void test("uses the recorded seed for reproducible identities and split coverage", () => {
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const first = runFuzzCorpus(fixture, "csi-byte-split");
  const changedFixture = { ...fixture, seed: `${fixture.seed}-changed` };
  const changed = runFuzzCorpus(changedFixture, "csi-byte-split");

  assert.equal(first.generation.algorithm, "sytui.seeded-xorshift32.v1");
  assert.equal(first.generation.seed, fixture.seed);
  assert.equal(first.executions[0].generation.splitVariants, 32);
  assert.equal(first.executions[0].generation.splitCoverage.mode, "explicit");
  assert.equal(first.executions[0].generation.splitCoverage.executedVariants, 1);
  assert.equal(first.executions[0].generation.splitCoverage.exhaustive, false);
  assert.equal(first.executions[0].generation.splitCoverage.totalVariants, 32);
  assert.equal(
    first.executions[0].generation.splitCoverage.selected.boundaryIndices.length + 1,
    first.executions[0].generation.splitCoverage.selected.chunkCount,
  );
  assert.equal(enumerateByteSplits([1, 2, 3, 4]).length, 8);
  assert.throws(
    () =>
      enumerateByteSplits(
        Array.from({ length: 17 }, () => 1),
        1,
      ),
    /exceeds 16 bytes/u,
  );
  assert.notEqual(first.executions[0].caseIdentity, changed.executions[0].caseIdentity);
  assert.notEqual(first.executions[0].inputDigest, changed.executions[0].inputDigest);
});

void test("rejects unsafe fixture ceilings before generating split inputs", () => {
  const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.throws(
    () => runFuzzCorpus({ ...fixture, limits: { ...fixture.limits, maxInputBytes: 4_194_304 } }),
    /maxInputBytes exceeds/u,
  );
  assert.throws(
    () => runFuzzCorpus({ ...fixture, limits: { ...fixture.limits, maxOutputBytes: 4_194_304 } }),
    /maxOutputBytes exceeds/u,
  );
  assert.throws(
    () => runFuzzCorpus({ ...fixture, limits: { ...fixture.limits, caseTimeoutMs: 10_001 } }),
    /caseTimeoutMs exceeds/u,
  );
  assert.throws(
    () => runFuzzCorpus({ ...fixture, limits: { ...fixture.limits, maxEventsPerFeed: 4_097 } }),
    /maxEventsPerFeed exceeds/u,
  );
  assert.throws(
    () =>
      runFuzzCorpus({
        ...fixture,
        mutations: [
          ...fixture.mutations,
          {
            id: "too-many-split-feeds",
            seedId: "text",
            kind: "byte-split",
            chunkLengths: Array.from({ length: 1_025 }, () => 1),
          },
        ],
      }),
    /chunkLengths exceeds/u,
  );
});

void test("terminates hanging and flooding child processes fail closed", () => {
  const hanging = runBoundedProcess([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
    cwd: ROOT,
    env: {},
    timeoutMs: 100,
    maxOutputBytes: 1024,
  });
  assert.equal(hanging.timedOut, true);
  assert.equal(hanging.treeKilled, true);

  const flooding = runBoundedProcess(
    [process.execPath, "-e", "process.stdout.write('x'.repeat(1000000))"],
    { cwd: ROOT, env: {}, timeoutMs: 1000, maxOutputBytes: 256 },
  );
  assert.equal(flooding.outputLimitExceeded, true);
  assert.equal(flooding.treeKilled, true);
  assert.ok(flooding.outputBytes > 256);

  assert.throws(
    () =>
      runBoundedProcess([process.execPath, "-e", ""], {
        cwd: ROOT,
        env: {},
        timeoutMs: Number.MAX_SAFE_INTEGER,
        maxOutputBytes: 1024,
      }),
    /timeoutMs exceeds/u,
  );
});

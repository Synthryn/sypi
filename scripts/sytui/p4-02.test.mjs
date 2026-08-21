import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import {
  buildTierBcdArtifacts,
  createTestExecutionCache,
  evaluateScheduledJob,
  isTestExecutionCache,
  loadControlledRouteAttestationInput,
  loadTierBcdLab,
  routeAttestationPayload,
  sha256Text,
  runScheduledJob,
  scheduleEnvelopePayloadText,
  scheduleEvaluatorDigest,
  scheduleRunDigest,
  selectedScheduleReceipt,
  selectedUnsignedScheduleReceipt,
  validateTierBcdLab,
  verifyUnsignedScheduleReceipt,
  verifySelectedScheduleReceipt,
} from "../../benchmarks/sytui/tier-bcd-lab.mjs";
import {
  buildExecutionEnvironment,
  executeSecurityCase,
  EXECUTION_ENVIRONMENT_POLICY,
  EXECUTION_ENVIRONMENT_POLICY_DIGEST,
} from "../../benchmarks/sytui/tier-c-evaluator.mjs";

const testExecutionCache = createTestExecutionCache();

function buildArtifacts(lab, options = {}) {
  return buildTierBcdArtifacts(lab, { ...options, executionCache: testExecutionCache });
}

function compareCapabilities(left, right) {
  return (
    left.scheduleId.localeCompare(right.scheduleId) ||
    left.capability.localeCompare(right.capability)
  );
}

void test("validates change jobs, schedules, and release targets", () => {
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  assert.equal(validated.jobs.length, 5);
  assert.equal(validated.schedules.length, 5);
  assert.equal(validated.targets.length, 6);
  assert.ok(validated.jobs.every((job) => job.trigger.kind === "change"));
  assert.ok(validated.schedules.every((schedule) => schedule.timezone === "UTC"));
});

void test("does not activate the test cache from production-shaped options", () => {
  const values = new Map();
  assert.equal(isTestExecutionCache({ testOnly: true, values }), false);
  assert.equal(isTestExecutionCache(testExecutionCache), true);
});

void test("isolates production boundary environment and binds its policy evidence", () => {
  const secretName = "SYTUI_P4_02_SECRET";
  const previousSecret = process.env[secretName];
  process.env[secretName] = "must-not-cross-boundary";
  try {
    const environment = buildExecutionEnvironment("class-escalation-component");
    assert.deepEqual(
      Object.keys(environment).toSorted(),
      [
        EXECUTION_ENVIRONMENT_POLICY.caseVariable,
        ...EXECUTION_ENVIRONMENT_POLICY.runtimeVariables,
      ].toSorted(),
    );
    assert.equal(environment[secretName], undefined);

    const probe = spawnSync(
      process.execPath,
      ["-e", `process.stdout.write(process.env.${secretName} ?? "")`],
      { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8", env: environment },
    );
    assert.equal(probe.status, 0);
    assert.equal(probe.stdout, "");

    const execution = executeSecurityCase(
      {
        id: "class-escalation-component",
        expected: {
          outcome: "rejected",
          code: "SYTUI_COMPONENT_INVALID_INPUT",
          stateMutation: false,
          authority: "unchanged",
        },
      },
      "adversarial-security",
    );
    assert.equal(execution.status, "passed");
    assert.equal(execution.execution.environmentPolicyDigest, EXECUTION_ENVIRONMENT_POLICY_DIGEST);
    assert.deepEqual(execution.execution.environmentKeys, Object.keys(environment).toSorted());
    assert.doesNotMatch(JSON.stringify(execution), /must-not-cross-boundary/u);
  } finally {
    if (previousSecret === undefined) Reflect.deleteProperty(process.env, secretName);
    else process.env[secretName] = previousSecret;
  }
});

void test("builds deterministic conditional evidence and executable schedule receipts", async () => {
  const lab = loadTierBcdLab();
  const first = await buildArtifacts(lab);
  const second = await buildArtifacts(lab);
  assert.deepEqual(second, first);
  const report = JSON.parse(first["tier-bcd-report.json"]);
  assert.equal(report.claims.physicalRouteClaims, 0);
  assert.equal(report.claims.supportedCells, 0);
  assert.ok(report.changeJobs.every((job) => job.status === "conditional"));
  assert.ok(report.release.targets.every((target) => target.status === "conditional"));
  assert.ok(report.schedules.every((schedule) => ["passed", "blocked"].includes(schedule.status)));
  const failureLog = JSON.parse(first["scheduled-failure-log.json"]);
  assert.equal(failureLog.status, "blocked");
  assert.equal(failureLog.failClosed, true);
  assert.equal(failureLog.runs.length, 5);
  const underlyingFailures = failureLog.runs.flatMap((run) =>
    run.failures.map((failure) => ({ scheduleId: run.id, ...failure })),
  );
  assert.deepEqual(failureLog.failures, underlyingFailures);
  assert.ok(
    failureLog.failures.every(
      (failure) =>
        typeof failure.scheduleId === "string" &&
        typeof failure.id === "string" &&
        typeof failure.reason === "string",
    ),
  );
  assert.ok(failureLog.runs.every((run) => run.scheduler.status !== "verified"));
  const underlyingBlockers = failureLog.runs.flatMap((run) =>
    run.blockers.map((blocker) => ({ scheduleId: run.id, ...blocker })),
  );
  assert.deepEqual(failureLog.blockers, underlyingBlockers);
  assert.ok(failureLog.blockers.length >= 11);
  assert.equal(
    failureLog.capabilityDisables.length,
    failureLog.failures.length + failureLog.blockers.length,
  );
  const expectedCapabilityDisables = [
    ...failureLog.failures.map((failure) => ({
      scheduleId: failure.scheduleId,
      capability: `schedule:${failure.scheduleId}:${failure.id}`,
    })),
    ...failureLog.blockers.map((blocker) => {
      if (typeof blocker.caseId === "string") {
        return {
          scheduleId: blocker.scheduleId,
          capability: `schedule:${blocker.scheduleId}:${blocker.caseId}`,
        };
      }
      if (typeof blocker.targetId === "string") {
        return {
          scheduleId: blocker.scheduleId,
          capability: `route:${blocker.targetId}`,
        };
      }
      assert.equal(blocker.id, `schedule-provenance:${blocker.scheduleId}`);
      return {
        scheduleId: blocker.scheduleId,
        capability: `schedule:${blocker.scheduleId}:provenance`,
      };
    }),
  ];
  assert.deepEqual(
    failureLog.capabilityDisables
      .map((disable) => ({ scheduleId: disable.scheduleId, capability: disable.capability }))
      .toSorted(compareCapabilities),
    expectedCapabilityDisables.toSorted(compareCapabilities),
  );
  assert.ok(
    failureLog.capabilityDisables.every(
      (disable) =>
        disable.status === "disabled" &&
        typeof disable.scheduleId === "string" &&
        typeof disable.capability === "string",
    ),
  );
});

void test("locks parser witnesses as test-only and fails closed for uninstalled parsers", async () => {
  const artifacts = await buildArtifacts(loadTierBcdLab());
  const lock = JSON.parse(artifacts["witness-lock.json"]);
  assert.deepEqual(
    lock.witnesses.map((witness) => witness.id),
    ["xterm-js-headless", "vt100", "wezterm"],
  );
  assert.ok(lock.witnesses.every((witness) => witness.testOnly === true));
  const xterm = lock.witnesses.find((witness) => witness.id === "xterm-js-headless");
  assert.ok(xterm);
  if (xterm.availability === "available") {
    assert.equal(xterm.version, "6.0.0");
    assert.equal(xterm.license, "MIT");
    assert.match(xterm.hash, /^[a-f0-9]{64}$/u);
    assert.equal(xterm.sha256, xterm.hash);
  } else {
    assert.equal(xterm.version, null);
    assert.equal(xterm.hash, null);
  }
  for (const id of ["vt100", "wezterm"]) {
    const witness = lock.witnesses.find((candidate) => candidate.id === id);
    assert.ok(witness);
    assert.equal(witness.availability, "conditional");
    assert.equal(witness.version, null);
    assert.equal(witness.license, null);
    assert.equal(witness.hash, null);
    assert.equal(witness.sha256, null);
  }
});

function trustedEvidenceFor(target, job, overrides = {}) {
  const keyId = "test-key-01";
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const expectedCommit = "c".repeat(64);
  const evidence = {
    schemaVersion: 1,
    ticket: "P4-02",
    targetId: target.id,
    jobId: job.id,
    platform: target.platform,
    architecture: target.architecture,
    route: target.route,
    workerId: `${target.platform}-${target.architecture}-worker-01`,
    receiptId: `${target.id}-receipt-01`,
    observedAt: "2026-08-20",
    ...overrides,
  };
  const attestation = {
    schemaVersion: 1,
    algorithm: "ed25519",
    issuer: "sytui-controlled-ci",
    keyId,
    workerId: evidence.workerId,
    targetId: evidence.targetId,
    jobId: evidence.jobId,
    platform: evidence.platform,
    architecture: evidence.architecture,
    route: evidence.route,
    receiptId: evidence.receiptId,
    observedAt: evidence.observedAt,
    source: "dedicated worker route receipt",
    commit: expectedCommit,
    specRevision: "sytui.core:0.2",
    fixtureDigest: "0".repeat(64),
    probe: {
      routeObserved: true,
      ptyObserved: true,
      conptyObserved: job.kind === "conpty",
      multiplexerObserved: job.kind === "multiplexer",
    },
    signature: "",
  };
  attestation.signature = sign(
    null,
    Buffer.from(routeAttestationPayload(attestation)),
    privateKey,
  ).toString("base64url");
  return {
    evidence: { ...evidence, source: attestation.source, attestation },
    privateKey,
    options: {
      expectedCommit,
      testOnly: true,
      attestationTrust: new Map([
        [
          keyId,
          {
            workerId: evidence.workerId,
            publicKey: publicKey.export({ format: "pem", type: "spki" }),
          },
        ],
      ]),
    },
  };
}

void test("rejects a self-rooted route registry even with a caller-controlled digest", async () => {
  const lab = loadTierBcdLab();
  const target = lab.cases.releaseTargets.find((candidate) => candidate.id === "darwin-arm64-pty");
  const job = lab.cases.jobs.find((candidate) => candidate.id === "pty-posix");
  assert.ok(target);
  assert.ok(job);
  const trusted = trustedEvidenceFor(target, job);
  trusted.evidence.attestation.fixtureDigest = lab.fixtureDigest;
  trusted.evidence.attestation.signature = sign(
    null,
    Buffer.from(routeAttestationPayload(trusted.evidence.attestation)),
    trusted.privateKey,
  ).toString("base64url");
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-controlled-trust-"));
  const previousDigest = process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256;
  const previousPath = process.env.SYTUI_ROUTE_ATTESTATION_TRUST_PATH;
  const previousAlias = process.env.SYTUI_ROUTE_ATTESTATION_TRUST;
  try {
    const trustPath = join(root, "route-trust.json");
    const trustBytes = `${JSON.stringify({
      schemaVersion: 1,
      issuer: "sytui-controlled-ci",
      keys: Object.fromEntries(trusted.options.attestationTrust),
    })}\n`;
    writeFileSync(trustPath, trustBytes, { mode: 0o600 });
    process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256 = sha256Text(trustBytes);
    Reflect.deleteProperty(process.env, "SYTUI_ROUTE_ATTESTATION_TRUST_PATH");
    Reflect.deleteProperty(process.env, "SYTUI_ROUTE_ATTESTATION_TRUST");
    const controlled = loadControlledRouteAttestationInput({ trustPath });
    assert.equal(controlled.attestationTrustMode, undefined);
    assert.match(controlled.routeAttestationInputError, /keyId|root signature/u);

    const evidencePath = join(root, "receipt.json");
    writeFileSync(evidencePath, `${JSON.stringify(trusted.evidence)}\n`);
    const artifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, evidencePath]]),
      expectedCommit: trusted.options.expectedCommit,
      ...controlled,
    });
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const row = report.release.targets.find((candidate) => candidate.id === target.id);
    assert.ok(row);
    assert.equal(row.routeEvidence, "conditional");
    assert.equal(row.attestationStatus, "unavailable");
    assert.equal(report.attestationPolicy.trustedKeyCount, 0);

    process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256 = "0".repeat(64);
    const rejected = loadControlledRouteAttestationInput({ trustPath });
    assert.equal(rejected.attestationTrustMode, undefined);
    assert.match(rejected.routeAttestationInputError, /does not match its pin/u);
  } finally {
    if (previousDigest === undefined) {
      Reflect.deleteProperty(process.env, "SYTUI_ROUTE_ATTESTATION_TRUST_SHA256");
    } else {
      process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256 = previousDigest;
    }
    if (previousPath === undefined) {
      Reflect.deleteProperty(process.env, "SYTUI_ROUTE_ATTESTATION_TRUST_PATH");
    } else {
      process.env.SYTUI_ROUTE_ATTESTATION_TRUST_PATH = previousPath;
    }
    if (previousAlias === undefined) {
      Reflect.deleteProperty(process.env, "SYTUI_ROUTE_ATTESTATION_TRUST");
    } else {
      process.env.SYTUI_ROUTE_ATTESTATION_TRUST = previousAlias;
    }
    rmSync(root, { force: true, recursive: true });
  }
});

void test("admits a fixed root-signed route registry and records its anchor", async () => {
  const lab = loadTierBcdLab();
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-root-signed-trust-"));
  const previousDigest = process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256;
  try {
    const trustPath = join(root, "route-trust.json");
    const receiptPath = join(root, "route-receipt.json");
    const trustBytes = readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-registry.json",
      ),
    );
    const receiptBytes = readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-receipt.json",
      ),
    );
    writeFileSync(trustPath, trustBytes, { mode: 0o600 });
    writeFileSync(receiptPath, receiptBytes, { mode: 0o600 });
    process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256 = sha256Text(trustBytes);
    const controlled = loadControlledRouteAttestationInput({ trustPath });
    assert.equal(controlled.attestationTrustMode, "controlled");
    assert.equal(controlled.attestationTrustDigest, sha256Text(trustBytes));
    assert.match(controlled.attestationTrustAnchorDigest, /^[a-f0-9]{64}$/u);
    assert.equal(controlled.attestationTrustRootKeyId, "sytui-control-plane-root-01");
    assert.match(controlled.attestationTrustRootDigest, /^[a-f0-9]{64}$/u);

    const artifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([["darwin-arm64-pty", receiptPath]]),
      expectedCommit: "c".repeat(64),
      ...controlled,
    });
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const row = report.release.targets.find((candidate) => candidate.id === "darwin-arm64-pty");
    assert.ok(row);
    assert.equal(row.routeEvidence, "available");
    assert.equal(row.attestationStatus, "verified");
    assert.equal(row.receipt.attestationStatus, undefined);
    assert.equal(row.receipt.workerId, "darwin-arm64-hermetic-worker-01");
    assert.match(row.receipt.attestation.signature, /^[A-Za-z0-9_-]{64,}$/u);
    assert.equal(row.receipt.attestation.probe.routeObserved, true);
    assert.equal(row.evidence.attestationTrustDigest, controlled.attestationTrustDigest);
    assert.equal(
      row.evidence.attestationTrustAnchorDigest,
      controlled.attestationTrustAnchorDigest,
    );
    assert.equal(
      report.attestationPolicy.trustAnchorDigest,
      controlled.attestationTrustAnchorDigest,
    );
    const releaseRun = report.schedules.find((candidate) => candidate.kind === "release-lab");
    assert.ok(releaseRun);
    const boundCase = releaseRun.releaseLab.cases.find(
      (candidate) => candidate.id === "terminal-darwin-arm64-pty",
    );
    assert.ok(boundCase);
    assert.equal(boundCase.status, "conditional");
    assert.equal(boundCase.observed.physicalClaim, false);
    assert.equal(boundCase.match, true);
    assert.equal(releaseRun.status, "blocked");
    assert.equal(releaseRun.releaseLab.report.claims.physicalRouteClaims, 0);

    const replayPath = join(root, "replayed-trust.json");
    const replayBytes = Buffer.from(
      trustBytes.toString("utf8").replace("hermetic-route-worker-01", "forged-route-worker-01"),
    );
    writeFileSync(replayPath, replayBytes, { mode: 0o600 });
    process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256 = sha256Text(readFileSync(replayPath));
    const replay = loadControlledRouteAttestationInput({ trustPath: replayPath });
    assert.equal(replay.attestationTrustMode, undefined);
    assert.match(replay.routeAttestationInputError, /root signature/u);
  } finally {
    if (previousDigest === undefined) {
      Reflect.deleteProperty(process.env, "SYTUI_ROUTE_ATTESTATION_TRUST_SHA256");
    } else {
      process.env.SYTUI_ROUTE_ATTESTATION_TRUST_SHA256 = previousDigest;
    }
    rmSync(root, { force: true, recursive: true });
  }
});

void test("keeps caller-generated target receipts conditional", async () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-evidence-"));
  try {
    const evidencePath = join(root, "pty-posix.json");
    const lab = loadTierBcdLab();
    const target = lab.cases.releaseTargets.find(
      (candidate) => candidate.id === "darwin-arm64-pty",
    );
    const jobDefinition = lab.cases.jobs.find((candidate) => candidate.id === "pty-posix");
    assert.ok(target);
    assert.ok(jobDefinition);
    const fixtureDigest = lab.fixtureDigest;
    const trusted = trustedEvidenceFor(target, jobDefinition);
    trusted.evidence.attestation.fixtureDigest = fixtureDigest;
    trusted.evidence.attestation.signature = sign(
      null,
      Buffer.from(routeAttestationPayload(trusted.evidence.attestation)),
      trusted.privateKey,
    ).toString("base64url");
    writeFileSync(evidencePath, `${JSON.stringify(trusted.evidence)}\n`);
    const artifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, evidencePath]]),
      ...trusted.options,
    });
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const job = report.changeJobs.find((candidate) => candidate.id === "pty-posix");
    assert.ok(job);
    const targetRow = report.release.targets.find(
      (candidate) => candidate.id === "darwin-arm64-pty",
    );
    assert.ok(targetRow);
    assert.equal(targetRow.routeEvidence, "conditional");
    assert.equal(job.status, "conditional");
    assert.deepEqual(job.supportedTargets, []);
    assert.equal(report.claims.physicalRouteClaims, 0);
    assert.equal(targetRow.status, "conditional");
    assert.equal(
      report.release.targets.find((candidate) => candidate.id === "linux-x64-pty").status,
      "conditional",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects cross-target, incomplete, and forged route receipts", async () => {
  const lab = loadTierBcdLab();
  const target = lab.cases.releaseTargets.find((candidate) => candidate.id === "darwin-arm64-pty");
  const otherTarget = lab.cases.releaseTargets.find(
    (candidate) => candidate.id === "linux-x64-pty",
  );
  const job = lab.cases.jobs.find((candidate) => candidate.id === "pty-posix");
  assert.ok(target);
  assert.ok(otherTarget);
  assert.ok(job);
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-invalid-evidence-"));
  try {
    const crossTarget = join(root, "cross-target.json");
    const cross = trustedEvidenceFor(otherTarget, job);
    writeFileSync(crossTarget, `${JSON.stringify(cross.evidence)}\n`);
    const crossArtifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, crossTarget]]),
      ...cross.options,
    });
    assert.equal(JSON.parse(crossArtifacts["tier-bcd-report.json"]).claims.physicalRouteClaims, 0);

    const incomplete = join(root, "incomplete.json");
    const incompleteEvidence = trustedEvidenceFor(target, job).evidence;
    delete incompleteEvidence.architecture;
    writeFileSync(incomplete, `${JSON.stringify(incompleteEvidence)}\n`);
    const incompleteArtifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, incomplete]]),
    });
    assert.equal(
      JSON.parse(incompleteArtifacts["tier-bcd-report.json"]).claims.physicalRouteClaims,
      0,
    );

    const forged = join(root, "forged.json");
    const forgedEvidence = trustedEvidenceFor(target, job).evidence;
    forgedEvidence.route = "conpty";
    writeFileSync(forged, `${JSON.stringify(forgedEvidence)}\n`);
    const forgedArtifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, forged]]),
    });
    assert.equal(JSON.parse(forgedArtifacts["tier-bcd-report.json"]).claims.physicalRouteClaims, 0);

    const staleDigest = join(root, "stale-digest.json");
    const staleEvidence = trustedEvidenceFor(target, job).evidence;
    staleEvidence.attestation.signature = "0".repeat(86);
    writeFileSync(staleDigest, `${JSON.stringify(staleEvidence)}\n`);
    const staleArtifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, staleDigest]]),
    });
    assert.equal(JSON.parse(staleArtifacts["tier-bcd-report.json"]).claims.physicalRouteClaims, 0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects job-level evidence and records a deterministic schedule result", async () => {
  const lab = loadTierBcdLab();
  await assert.rejects(
    () => buildArtifacts(lab, { evidencePathByJob: new Map() }),
    /job-level route evidence is unsupported/,
  );
  const validated = validateTierBcdLab(lab);
  const rows = validated.targets.map((target) => ({
    ...target,
    status: "conditional",
    reason: "no target evidence",
    nextCommand: "provision target",
  }));
  const schedule = validated.schedules.find((candidate) => candidate.kind === "release-lab");
  assert.ok(schedule);
  const run = runScheduledJob(schedule, validated, rows);
  assert.equal(run.status, "blocked");
  const releaseCaseBlockers = run.releaseLab.cases.filter(
    (execution) => execution.status !== "passed",
  );
  assert.equal(run.blockers.length, validated.targets.length + releaseCaseBlockers.length + 1);
  assert.equal(
    run.capabilityDisables.length,
    validated.targets.length + releaseCaseBlockers.length + 1,
  );
  assert.equal(run.scheduler.status, "unavailable");
});

void test("executes every scheduled corpus case and records oracle-bound evidence", async () => {
  const artifacts = await buildArtifacts(loadTierBcdLab());
  const receipt = JSON.parse(artifacts["scheduled-failure-log.json"]);
  for (const run of receipt.runs.filter((candidate) => candidate.tier === "C")) {
    if (run.kind === "fuzz") {
      assert.equal(run.executions.length, 23);
      assert.ok(
        run.executions.every(
          (execution) =>
            /^[a-f0-9]{64}$/u.test(execution.inputDigest) &&
            /^[a-f0-9]{64}$/u.test(execution.implementationDigest) &&
            /^[a-f0-9]{64}$/u.test(execution.executionDigest) &&
            /^[a-f0-9]{64}$/u.test(execution.execution.environmentPolicyDigest) &&
            /^[a-f0-9]{64}$/u.test(execution.execution.environmentDigest),
        ),
      );
    } else {
      assert.equal(run.executions.length, 22);
      assert.ok(run.executions.every((execution) => execution.parser.execution.length > 0));
      assert.ok(run.executions.every((execution) => execution.security.execution.length > 0));
      assert.ok(
        run.executions.every(
          (execution) =>
            /^[a-f0-9]{64}$/u.test(execution.execution.commandDigest) &&
            /^[a-f0-9]{64}$/u.test(execution.execution.implementationDigest) &&
            execution.execution.environmentPolicyDigest === EXECUTION_ENVIRONMENT_POLICY_DIGEST &&
            /^[a-f0-9]{64}$/u.test(execution.execution.environmentDigest) &&
            execution.execution.environmentKeys.includes(
              EXECUTION_ENVIRONMENT_POLICY.caseVariable,
            ) &&
            execution.execution.implementationSources.length > 0,
        ),
      );
      assert.ok(
        run.executions.every((execution) =>
          execution.status === "passed" ? execution.match === true : execution.match === false,
        ),
      );
      assert.ok(
        run.executions.every((execution) => /^[a-f0-9]{64}$/u.test(execution.executionDigest)),
      );
    }
  }
});

void test("invokes the release executor and binds its case evidence to the schedule receipt", async () => {
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  const artifacts = await buildArtifacts(lab);
  const failureLog = JSON.parse(artifacts["scheduled-failure-log.json"]);
  const run = failureLog.runs.find((candidate) => candidate.kind === "release-lab");
  assert.ok(run);
  assert.match(run.runner.executorCommand, /release-lab-executor\.mjs/u);
  assert.equal(run.releaseLab.command, run.runner.executorCommand);
  assert.equal(run.releaseLab.fixtureDigest, run.releaseLab.report.fixtureDigest);
  assert.equal(run.releaseLab.cases.length, 13);
  assert.equal(run.releaseLab.evidenceCases.length, 13);
  assert.ok(
    run.releaseLab.cases.every(
      (execution) =>
        typeof execution.oracle === "object" &&
        typeof execution.observed === "object" &&
        execution.evidence.fixtureDigest === run.releaseLab.fixtureDigest &&
        /^[a-f0-9]{64}$/u.test(execution.evidence.caseDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.evidence.oracleDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.evidence.implementationDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.evidence.commandDigest) &&
        /^[a-f0-9]{64}$/u.test(execution.evidence.executionDigest),
    ),
  );
  const physical = run.releaseLab.cases.filter((execution) => execution.matrix === "terminal");
  assert.ok(physical.every((execution) => execution.status === "conditional"));
  assert.ok(physical.every((execution) => execution.observed.physicalClaim === false));
  const install = run.releaseLab.cases.filter((execution) => execution.matrix === "install");
  assert.ok(
    install
      .filter((execution) => ["install-no-hooks", "install-hook-rejection"].includes(execution.id))
      .every((execution) => execution.status === "passed"),
  );
  assert.ok(
    install
      .filter((execution) =>
        ["install-upgrade-recovery", "install-packed-install"].includes(execution.id),
      )
      .every(
        (execution) => execution.status === "unavailable" && execution.observed.capabilityDisabled,
      ),
  );

  const schedule = validated.schedules.find((candidate) => candidate.kind === "release-lab");
  assert.ok(schedule);
  const selected = selectedScheduleReceipt(run, validated);
  verifySelectedScheduleReceipt(selected, schedule, validated);
  selected.runs[0].releaseLab.cases[0].observed.physicalClaim = true;
  assert.throws(
    () => verifySelectedScheduleReceipt(selected, schedule, validated),
    /selected schedule receipt run digest is stale/u,
  );
});

void test("persists only the selected schedule run and never admits a local pass", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-schedule-"));
  try {
    const output = join(root, "nightly-adversarial");
    const result = spawnSync(
      process.execPath,
      [
        "benchmarks/sytui/tier-bcd-lab.mjs",
        "--schedule",
        "nightly-adversarial",
        "--output",
        output,
      ],
      { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8" },
    );
    assert.equal(result.status, 2);
    const receipt = JSON.parse(readFileSync(join(output, "scheduled-failure-log.json"), "utf8"));
    const unsignedReceipt = JSON.parse(
      readFileSync(join(output, "scheduled-unsigned-receipt.json"), "utf8"),
    );
    assert.equal(receipt.runs.length, 1);
    assert.equal(receipt.runs[0].id, "nightly-adversarial");
    assert.equal(receipt.status, receipt.runs[0].status);
    assert.equal(receipt.status, "blocked");
    assert.equal(receipt.scheduler.status, "unavailable");
    assert.equal(unsignedReceipt.scheduleId, "nightly-adversarial");
    assert.equal(unsignedReceipt.status, receipt.runs[0].underlyingStatus);
    assert.equal(unsignedReceipt.run.scheduler, undefined);
    assert.equal(unsignedReceipt.runDigest, scheduleRunDigest(unsignedReceipt.run));
    assert.notEqual(unsignedReceipt.runDigest, scheduleRunDigest(receipt.runs[0]));
    assert.ok(receipt.blockers.every((blocker) => blocker.scheduleId === "nightly-adversarial"));
    assert.ok(
      receipt.capabilityDisables.every((disable) => disable.scheduleId === "nightly-adversarial"),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("admits the exact persisted evaluator run in the second scheduler phase", () => {
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  const schedule = validated.schedules.find((candidate) => candidate.kind === "adversarial");
  assert.ok(schedule);
  const rows = [];
  const unsignedRun = evaluateScheduledJob(schedule, validated, rows, {
    executionCache: testExecutionCache,
  });
  const unsignedReceipt = selectedUnsignedScheduleReceipt(unsignedRun, validated);
  verifyUnsignedScheduleReceipt(unsignedReceipt, schedule, validated);
  const signed = signedSchedulerFixture(schedule, validated, rows);
  const admitted = runScheduledJob(schedule, validated, rows, {
    ...signed.options,
    unsignedRun: unsignedReceipt.run,
  });
  assert.equal(admitted.scheduler.status, "verified");
  assert.equal(admitted.scheduler.envelope.runDigest, unsignedReceipt.runDigest);
  const selected = selectedScheduleReceipt(admitted, validated);
  assert.equal(selected.runDigest, unsignedReceipt.runDigest);
  verifySelectedScheduleReceipt(selected, schedule, validated, signed.options);

  const mutated = structuredClone(unsignedReceipt);
  mutated.run.blockers = [...(mutated.run.blockers ?? []), { id: "tampered" }];
  assert.throws(
    () => verifyUnsignedScheduleReceipt(mutated, schedule, validated),
    /unsigned schedule receipt run digest is stale/u,
  );
  const admittedMutation = structuredClone(unsignedReceipt);
  admittedMutation.run.scheduler = { status: "verified" };
  assert.throws(
    () => verifyUnsignedScheduleReceipt(admittedMutation, schedule, validated),
    /admission-mutated run/u,
  );
});

function signedSchedulerFixture(schedule, validated, rows, overrides = {}) {
  const base = evaluateScheduledJob(schedule, validated, rows, {
    executionCache: testExecutionCache,
  });
  const keyId = "scheduler-test-key";
  const expectedCommit = "d".repeat(64);
  const workflowId = "sytui-test-workflow";
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const envelope = {
    schemaVersion: 1,
    algorithm: "ed25519",
    issuer: "sytui-controlled-scheduler",
    keyId,
    scheduleId: schedule.id,
    runId: base.id,
    uniqueRunId: `${schedule.id}-run-01`,
    workflowId,
    startedAt: "2026-08-20T02:00:00Z",
    finishedAt: "2026-08-20T02:01:00Z",
    commit: expectedCommit,
    specRevision: "sytui.core:0.2",
    fixtureDigest: base.fixtureDigest,
    evaluatorDigest: scheduleEvaluatorDigest(base),
    runDigest: scheduleRunDigest(base),
    status: base.status,
    exitCode: base.status === "passed" ? 0 : base.status === "failed" ? 1 : 2,
    ...overrides,
    signature: "",
  };
  envelope.signature = sign(
    null,
    Buffer.from(scheduleEnvelopePayloadText(envelope)),
    privateKey,
  ).toString("base64url");
  return {
    base,
    envelope,
    options: {
      expectedCommit,
      expectedWorkflowId: workflowId,
      schedulerEnvelope: envelope,
      schedulerTrust: new Map([
        [
          keyId,
          {
            workflowId,
            publicKey: publicKey.export({ format: "pem", type: "spki" }),
          },
        ],
      ]),
      testOnly: true,
    },
  };
}

function corpusSchedulerFixture(lab, kind) {
  const validated = validateTierBcdLab(lab);
  const schedule = validated.schedules.find((candidate) => candidate.kind === kind);
  assert.ok(schedule);
  const reduced = structuredClone(validated);
  reduced.adversarial = {
    ...reduced.adversarial,
    corpus: [{ id: "unsupported-scheduler-test-case", expected: {} }],
  };
  return { schedule, validated: reduced, rows: [] };
}

void test("verifies signed corpus and release scheduler envelopes", () => {
  const lab = loadTierBcdLab();
  const releaseValidated = validateTierBcdLab(lab);
  const releaseSchedule = releaseValidated.schedules.find(
    (candidate) => candidate.kind === "release-lab",
  );
  assert.ok(releaseSchedule);
  const releaseRows = releaseValidated.targets.map((target) => ({
    ...target,
    status: "conditional",
    reason: "no target evidence",
    nextCommand: "provision target",
  }));
  const releaseSigned = signedSchedulerFixture(releaseSchedule, releaseValidated, releaseRows);
  const releaseRun = runScheduledJob(
    releaseSchedule,
    releaseValidated,
    releaseRows,
    releaseSigned.options,
  );
  assert.equal(releaseRun.scheduler.status, "verified");
  assert.equal(releaseRun.scheduler.envelope.runDigest, scheduleRunDigest(releaseSigned.base));

  const corpus = corpusSchedulerFixture(lab, "adversarial");
  const corpusSigned = signedSchedulerFixture(corpus.schedule, corpus.validated, corpus.rows);
  const corpusRun = runScheduledJob(
    corpus.schedule,
    corpus.validated,
    corpus.rows,
    corpusSigned.options,
  );
  assert.equal(corpusRun.scheduler.status, "verified");
  assert.equal(corpusRun.scheduler.envelope.fixtureDigest, corpusSigned.base.fixtureDigest);
});

void test("rejects stale scheduler fixture, evaluator, and run digests", () => {
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  const schedule = validated.schedules.find((candidate) => candidate.kind === "release-lab");
  assert.ok(schedule);
  const rows = validated.targets.map((target) => ({
    ...target,
    status: "conditional",
    reason: "no target evidence",
    nextCommand: "provision target",
  }));
  for (const field of ["fixtureDigest", "evaluatorDigest", "runDigest"]) {
    const signed = signedSchedulerFixture(schedule, validated, rows, {
      [field]: "e".repeat(64),
    });
    const run = runScheduledJob(schedule, validated, rows, signed.options);
    assert.equal(run.scheduler.status, "unavailable");
    assert.match(
      run.scheduler.reason,
      new RegExp(`${field.replace("Digest", " digest")} is stale`),
    );
  }
});

void test("rejects tampered selected scheduler receipts", () => {
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  const schedule = validated.schedules.find((candidate) => candidate.kind === "release-lab");
  assert.ok(schedule);
  const rows = validated.targets.map((target) => ({
    ...target,
    status: "conditional",
    reason: "no target evidence",
    nextCommand: "provision target",
  }));
  const signed = signedSchedulerFixture(schedule, validated, rows);
  const run = runScheduledJob(schedule, validated, rows, signed.options);
  const receipt = selectedScheduleReceipt(run, validated);
  verifySelectedScheduleReceipt(receipt, schedule, validated, signed.options);
  receipt.runs[0].blockers[0].reason = "tampered selected blocker";
  assert.throws(
    () => verifySelectedScheduleReceipt(receipt, schedule, validated, signed.options),
    /selected schedule receipt run digest is stale/,
  );
});

void test("ignores caller-selected route trust outside the test-only harness", async () => {
  const lab = loadTierBcdLab();
  const target = lab.cases.releaseTargets[0];
  const job = lab.cases.jobs.find((candidate) => candidate.id === target.job);
  assert.ok(job);
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-self-trust-"));
  try {
    const trusted = trustedEvidenceFor(target, job);
    trusted.evidence.attestation.fixtureDigest = lab.fixtureDigest;
    trusted.evidence.attestation.signature = sign(
      null,
      Buffer.from(routeAttestationPayload(trusted.evidence.attestation)),
      trusted.privateKey,
    ).toString("base64url");
    const path = join(root, "self-trust.json");
    writeFileSync(path, `${JSON.stringify(trusted.evidence)}\n`);
    const artifacts = await buildArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, path]]),
      expectedCommit: trusted.options.expectedCommit,
      attestationTrust: trusted.options.attestationTrust,
    });
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    assert.equal(report.claims.physicalRouteClaims, 0);
    assert.equal(report.attestationPolicy.trustedKeyCount, 0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("fails closed when the fixture oracle changes or a legacy receipt self-attests", async () => {
  const lab = loadTierBcdLab();
  const mutated = structuredClone(lab);
  mutated.adversarial.corpus[0].expected.code = "SYTUI_FORGED";
  const report = JSON.parse((await buildArtifacts(mutated))["scheduled-failure-log.json"]);
  const adversarial = report.runs.find((candidate) => candidate.id === "nightly-adversarial");
  assert.ok(adversarial);
  assert.ok(["failed", "blocked"].includes(adversarial.status));
  if (adversarial.underlyingStatus === "failed") {
    assert.equal(adversarial.failures[0].id, mutated.adversarial.corpus[0].id);
  } else {
    assert.equal(adversarial.underlyingStatus, "blocked");
  }
  assert.ok(adversarial.capabilityDisables.length > 0);

  const target = lab.cases.releaseTargets[0];
  const job = lab.cases.jobs.find((candidate) => candidate.id === target.job);
  assert.ok(job);
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-legacy-receipt-"));
  try {
    const path = join(root, "legacy.json");
    writeFileSync(
      path,
      `${JSON.stringify({
        schemaVersion: 1,
        ticket: "P4-02",
        targetId: target.id,
        jobId: job.id,
        platform: target.platform,
        architecture: target.architecture,
        route: target.route,
        routeObserved: true,
        ptyObserved: true,
        conptyObserved: false,
        multiplexerObserved: false,
        workerId: "caller-authored-worker",
        receiptId: "caller-authored-receipt",
        observedAt: "2026-08-20",
        source: "caller-authored",
        receiptDigest: "f".repeat(64),
      })}\n`,
    );
    const result = JSON.parse(
      (
        await buildArtifacts(lab, {
          evidencePathByTarget: new Map([[target.id, path]]),
        })
      )["tier-bcd-report.json"],
    );
    const row = result.release.targets.find((candidate) => candidate.id === target.id);
    assert.ok(row);
    assert.equal(row.routeEvidence, "conditional");
    assert.equal(result.claims.physicalRouteClaims, 0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("keeps scheduler signing in a later artifact admission phase", () => {
  const workflow = readFileSync(
    resolve(import.meta.dirname, "../../.github/workflows/sytui-release-lab.yml"),
    "utf8",
  );
  const executeIndex = workflow.indexOf("- name: execute scheduled SyTUI job");
  const handoffIndex = workflow.indexOf("- name: persist unsigned scheduler signer handoff");
  const admissionJobIndex = workflow.indexOf("  admission:");
  const admissionIndex = workflow.indexOf("- name: admit the exact unsigned receipt");
  const gateIndex = workflow.indexOf("- name: require an admitted green receipt");
  assert.ok(executeIndex >= 0);
  assert.ok(handoffIndex > executeIndex);
  assert.ok(admissionJobIndex > handoffIndex);
  assert.ok(admissionIndex > admissionJobIndex);
  assert.ok(gateIndex > admissionIndex);
  assert.match(
    workflow,
    /phase:\n\s+description: "execute a lab or admit an external signer response"/u,
  );
  assert.match(workflow, /source_run_id:/u);
  assert.match(workflow, /source_artifact:/u);
  assert.match(workflow, /signer_run_id:/u);
  assert.match(workflow, /signer_artifact:/u);
  assert.match(workflow, /download unsigned execution artifact/u);
  assert.match(workflow, /download external signer response artifact/u);
  assert.match(workflow, /signer-handoff\.json/u);
  assert.match(workflow, /sytui-scheduler-signing\/v1/u);
  assert.match(workflow, /requiredResponseFiles/u);
  assert.match(workflow, /bind its response to unsignedReceiptSha256/u);
  assert.match(workflow, /scheduler-response\.json/u);
  assert.match(workflow, /source_commit input does not match signer handoff/u);
  assert.match(workflow, /admitted receipt is not bound to the persisted unsigned receipt/u);
  assert.match(workflow, /external signer did not admit a successful run/u);
  assert.match(workflow, /SYTUI_SCHEDULER_ENVELOPE_PATH/u);
  assert.match(workflow, /SYTUI_SCHEDULER_TRUST_PATH/u);
  assert.match(workflow, /SYTUI_SCHEDULER_TRUST_SHA256/u);
  assert.match(workflow, /unsigned-receipt\.sha256/u);
  assert.match(workflow, /signer response was unavailable or admission failed/u);
  assert.match(
    workflow,
    /unsigned handoff awaits external signer admission; capability remains blocked/u,
  );
  assert.match(workflow, /checkout the execution commit/u);
  assert.match(workflow, /run-id: \$\{\{ inputs\.source_run_id \}\}/u);
  assert.match(workflow, /run-id: \$\{\{ inputs\.signer_run_id \}\}/u);
  assert.doesNotMatch(workflow, /SYTUI_ROUTE_ADMISSION_RUN_ID/u);
  assert.doesNotMatch(workflow, /post-execution scheduler signing and second admission/u);
});

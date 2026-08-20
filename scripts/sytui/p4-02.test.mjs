import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  buildTierBcdArtifacts,
  loadTierBcdLab,
  routeAttestationPayload,
  runScheduledJob,
  validateTierBcdLab,
} from "../../benchmarks/sytui/tier-bcd-lab.mjs";

void test("validates change jobs, schedules, and release targets", () => {
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  assert.equal(validated.jobs.length, 5);
  assert.equal(validated.schedules.length, 5);
  assert.equal(validated.targets.length, 6);
  assert.ok(validated.jobs.every((job) => job.trigger.kind === "change"));
  assert.ok(validated.schedules.every((schedule) => schedule.timezone === "UTC"));
});

void test("builds deterministic conditional evidence and executable schedule receipts", async () => {
  const lab = loadTierBcdLab();
  const first = await buildTierBcdArtifacts(lab);
  const second = await buildTierBcdArtifacts(lab);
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
  assert.equal(failureLog.failures.length, 0);
  assert.equal(failureLog.blockers.length, 6);
  assert.equal(failureLog.capabilityDisables.length, 6);
});

void test("locks parser witnesses as test-only and fails closed for uninstalled parsers", async () => {
  const artifacts = await buildTierBcdArtifacts(loadTierBcdLab());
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
      attestationTrust: new Map([
        [
          keyId,
          {
            workerId: evidence.workerId,
            publicKey: publicKey.export({ format: "pem", type: "spki" }).toString(),
          },
        ],
      ]),
    },
  };
}

void test("admits only a target-backed route receipt", async () => {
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
    const artifacts = await buildTierBcdArtifacts(lab, {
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
    assert.equal(targetRow.routeEvidence, "available");
    const parserAvailable = targetRow.parser === "available";
    assert.equal(job.status, parserAvailable ? "available" : "conditional");
    assert.deepEqual(job.supportedTargets, parserAvailable ? ["darwin-arm64-pty"] : []);
    assert.equal(report.claims.physicalRouteClaims, parserAvailable ? 1 : 0);
    assert.equal(targetRow.status, parserAvailable ? "available" : "conditional");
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
    const crossArtifacts = await buildTierBcdArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, crossTarget]]),
      ...cross.options,
    });
    assert.equal(JSON.parse(crossArtifacts["tier-bcd-report.json"]).claims.physicalRouteClaims, 0);

    const incomplete = join(root, "incomplete.json");
    const incompleteEvidence = trustedEvidenceFor(target, job).evidence;
    delete incompleteEvidence.architecture;
    writeFileSync(incomplete, `${JSON.stringify(incompleteEvidence)}\n`);
    const incompleteArtifacts = await buildTierBcdArtifacts(lab, {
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
    const forgedArtifacts = await buildTierBcdArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, forged]]),
    });
    assert.equal(JSON.parse(forgedArtifacts["tier-bcd-report.json"]).claims.physicalRouteClaims, 0);

    const staleDigest = join(root, "stale-digest.json");
    const staleEvidence = trustedEvidenceFor(target, job).evidence;
    staleEvidence.attestation.signature = "0".repeat(86);
    writeFileSync(staleDigest, `${JSON.stringify(staleEvidence)}\n`);
    const staleArtifacts = await buildTierBcdArtifacts(lab, {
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
    () => buildTierBcdArtifacts(lab, { evidencePathByJob: new Map() }),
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
  assert.equal(run.blockers.length, validated.targets.length);
  assert.equal(run.capabilityDisables.length, validated.targets.length);
});

void test("executes every scheduled corpus case and records oracle-bound evidence", async () => {
  const artifacts = await buildTierBcdArtifacts(loadTierBcdLab());
  const receipt = JSON.parse(artifacts["scheduled-failure-log.json"]);
  for (const run of receipt.runs.filter((candidate) => candidate.tier === "C")) {
    assert.equal(run.executions.length, 22);
    assert.ok(run.executions.every((execution) => execution.parser.execution.length > 0));
    assert.ok(run.executions.every((execution) => execution.security.execution.length > 0));
    assert.ok(run.executions.every((execution) => execution.match === true));
    assert.ok(
      run.executions.every((execution) => /^[a-f0-9]{64}$/u.test(execution.executionDigest)),
    );
  }
});

void test("fails closed when the fixture oracle changes or a legacy receipt self-attests", async () => {
  const lab = loadTierBcdLab();
  const mutated = structuredClone(lab);
  mutated.adversarial.corpus[0].expected.code = "SYTUI_FORGED";
  const report = JSON.parse((await buildTierBcdArtifacts(mutated))["scheduled-failure-log.json"]);
  const adversarial = report.runs.find((candidate) => candidate.id === "nightly-adversarial");
  assert.ok(adversarial);
  assert.equal(adversarial.status, "failed");
  assert.equal(adversarial.failures[0].id, mutated.adversarial.corpus[0].id);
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
        await buildTierBcdArtifacts(lab, {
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

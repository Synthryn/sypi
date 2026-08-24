import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";

import {
  buildReleaseEvidenceDiagnostic,
  RELEASE_EVIDENCE_WORKLOADS,
  validateRouteEvidenceReport,
} from "./release-evidence-gate.mjs";
import {
  RELEASE_EVIDENCE_FIXTURE_DIGEST,
  RELEASE_EVIDENCE_NODE_RUNTIMES,
  RELEASE_EVIDENCE_PHYSICAL_CASES,
  RELEASE_EVIDENCE_ROSTER,
  RELEASE_EVIDENCE_ROSTER_CASES,
  RELEASE_EVIDENCE_ROSTER_COVERAGE,
  RELEASE_EVIDENCE_ROSTER_DIGEST,
  RELEASE_EVIDENCE_ROSTER_VERSION,
} from "./release-evidence-roster.generated-data.mjs";
import { validateMandatoryRoster } from "./release-evidence-roster-validation.mjs";

const SPEC_REVISION = "sytui.core:0.5";
const DIGEST = "a".repeat(64);
const COMMIT = "a".repeat(64);

function coverage(enabled = false) {
  return Object.fromEntries(
    Object.entries(RELEASE_EVIDENCE_ROSTER_COVERAGE).map(([name, caseIds]) => [
      name,
      {
        status: enabled ? "enabled" : "disabled",
        caseIds: [...caseIds],
        ...(RELEASE_EVIDENCE_NODE_RUNTIMES.includes(name)
          ? {
              receiptDigests: enabled
                ? Object.fromEntries(
                    caseIds.map((caseId) => [
                      caseId,
                      createHash("sha256")
                        .update(`sytui-runtime-receipt:${name}:${caseId}`)
                        .digest("hex"),
                    ]),
                  )
                : {},
            }
          : {}),
        reason: enabled ? "all mandatory cases passed" : "trusted worker evidence is unavailable",
      },
    ]),
  );
}

function physicalObservation(admitted = false) {
  return {
    routeObserved: admitted,
    ptyObserved: admitted,
    physicalClaim: admitted,
    coverageObserved: admitted,
    capabilityDisabled: !admitted,
    receipt: {
      status: admitted ? "observed" : "skipped",
      state: admitted ? "observed" : "unknown",
      physicalRouteClaim: admitted,
      specRevision: SPEC_REVISION,
    },
  };
}

function caseFor(expected, complete = false) {
  const isPhysical = expected.matrix === "terminal";
  const isNative = expected.matrix === "accessibility" && expected.kind === "native-bridge";
  const observed = isPhysical
    ? physicalObservation(complete)
    : {
        status: complete ? "passed" : "conditional",
        nativeClaim: isNative && complete,
        coverage: expected.coverage,
        coverageObserved: complete,
        capabilityDisabled: !complete,
      };
  return {
    id: expected.id,
    matrix: expected.matrix,
    kind: expected.kind,
    coverage: expected.coverage,
    ...(isPhysical
      ? {
          platform: expected.platform,
          architecture: expected.architecture,
          route: expected.route,
        }
      : {}),
    status: complete ? "passed" : "conditional",
    match: true,
    evidenceDigest: DIGEST,
    nextCommand: complete ? "none" : "run authenticated release worker",
    blocker: complete ? null : { nextCommand: "run authenticated release worker" },
    observed,
  };
}

function routeReport(overrides = {}) {
  const complete = overrides.complete === true;
  const cases = RELEASE_EVIDENCE_ROSTER_CASES.map((expected) => caseFor(expected, complete));
  const report = {
    schemaVersion: 1,
    rosterVersion: RELEASE_EVIDENCE_ROSTER_VERSION,
    rosterDigest: RELEASE_EVIDENCE_ROSTER_DIGEST,
    fixtureDigest: RELEASE_EVIDENCE_FIXTURE_DIGEST,
    testDate: "2026-08-20",
    specRevision: SPEC_REVISION,
    status: complete ? "passed" : "conditional",
    failClosed: true,
    cases,
    coverage: coverage(complete),
    claims: {
      physicalRouteClaims: complete ? RELEASE_EVIDENCE_PHYSICAL_CASES.length : 0,
      nativeAccessibilityClaims: complete ? 2 : 0,
    },
    blockers: complete ? [] : [{ id: "route", nextCommand: "run authenticated release worker" }],
  };
  if (overrides.caseMutator !== undefined) overrides.caseMutator(report.cases);
  const { complete: _complete, caseMutator: _caseMutator, ...rest } = overrides;
  return { ...report, ...rest };
}

function routeAdmissionFor(report, overrides = {}) {
  return {
    schemaVersion: 1,
    ticket: "P4-02",
    kind: "physical-route",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: COMMIT,
    fixtureDigest: RELEASE_EVIDENCE_FIXTURE_DIGEST,
    rosterVersion: RELEASE_EVIDENCE_ROSTER_VERSION,
    rosterDigest: RELEASE_EVIDENCE_ROSTER_DIGEST,
    specRevision: SPEC_REVISION,
    testDate: report.testDate,
    nativeAccessibilityClaims: 2,
    reportDigest: canonicalHash(report),
    cases: RELEASE_EVIDENCE_PHYSICAL_CASES.map((expected) => ({
      id: expected.id,
      platform: expected.platform,
      architecture: expected.architecture,
      route: expected.route,
      evidenceDigest: DIGEST,
    })),
    runtimeReceipts: RELEASE_EVIDENCE_NODE_RUNTIMES.flatMap((runtime) =>
      Object.entries(report.coverage[runtime].receiptDigests).map(([caseId, receiptDigest]) => ({
        runtime,
        caseId,
        receiptDigest,
      })),
    ),
    signature: "a".repeat(64),
    ...overrides,
  };
}

function performanceEvidence(overrides = {}) {
  const environment = {
    environmentId: "linux-x64-dedicated",
    artifactHash: DIGEST,
    routeHash: DIGEST,
    runtime: "Node 22.0.0",
  };
  const report = {
    dedicatedHost: true,
    thresholdsEnforced: true,
    timing: { status: "enforced" },
    gate: { outcome: "passed" },
    evidence: {
      status: "accepted",
      environmentId: environment.environmentId,
      artifactHash: DIGEST,
      manifestHash: DIGEST,
    },
    measurements: RELEASE_EVIDENCE_WORKLOADS.map((workloadId) => ({
      workloadId,
      thresholdOutcome: "within-threshold",
    })),
  };
  const receipt = {
    schemaVersion: 1,
    ticket: "P4-04",
    environment,
    manifestHash: DIGEST,
    artifactHash: DIGEST,
    requiredWorkloads: [...RELEASE_EVIDENCE_WORKLOADS],
    report,
  };
  const evidenceHash = hashJson(receipt);
  return { ...receipt, evidenceHash, ...overrides };
}

function performanceAdmissionFor(evidence, overrides = {}) {
  return {
    schemaVersion: 1,
    ticket: "P4-04",
    kind: "dedicated-performance",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: COMMIT,
    environmentId: evidence.environment.environmentId,
    manifestHash: evidence.manifestHash,
    artifactHash: evidence.artifactHash,
    evidenceDigest: canonicalHash(evidence),
    reportDigest: canonicalHash(evidence.report),
    workloads: [...RELEASE_EVIDENCE_WORKLOADS],
    signature: "a".repeat(64),
    ...overrides,
  };
}

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function canonicalHash(value) {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

test("blocks absent physical and dedicated evidence without making claims", () => {
  const diagnostic = buildReleaseEvidenceDiagnostic();
  assert.equal(diagnostic.status, "blocked");
  assert.equal(diagnostic.failClosed, true);
  assert.deepEqual(diagnostic.claims, {
    physicalRouteClaims: 0,
    dedicatedPerformance: false,
  });
  assert.equal(diagnostic.blockers.length, 2);
});

test("accepts a complete versioned roster with Node 22 and 24 coverage", () => {
  const report = routeReport({ complete: true });
  const binding = validateMandatoryRoster(report);
  assert.deepEqual(RELEASE_EVIDENCE_NODE_RUNTIMES, ["node-22", "node-24"]);
  assert.equal(Object.isFrozen(RELEASE_EVIDENCE_ROSTER), true);
  assert.equal(Object.isFrozen(RELEASE_EVIDENCE_ROSTER.cases), true);
  assert.equal(binding.rosterVersion, RELEASE_EVIDENCE_ROSTER_VERSION);
  assert.equal(binding.rosterDigest, RELEASE_EVIDENCE_ROSTER_DIGEST);
  assert.equal(binding.physicalCases.length, RELEASE_EVIDENCE_PHYSICAL_CASES.length);
  assert.equal(report.claims.physicalRouteClaims, RELEASE_EVIDENCE_PHYSICAL_CASES.length);
  assert.equal(report.coverage["node-22"].status, "enabled");
  assert.equal(report.coverage["node-24"].status, "enabled");
  const validated = validateRouteEvidenceReport(report);
  assert.equal(validated.physicalRouteClaims, 0);
  assert.equal(validated.caseCount, RELEASE_EVIDENCE_ROSTER_CASES.length);
});

test("rejects a passed partial physical claim even with a signed admission", () => {
  const report = routeReport({ complete: true });
  const target = report.cases.find((item) => item.id === RELEASE_EVIDENCE_PHYSICAL_CASES[0].id);
  assert.ok(target);
  target.observed = physicalObservation(false);
  report.claims.physicalRouteClaims = RELEASE_EVIDENCE_PHYSICAL_CASES.length - 1;
  assert.throws(
    () => validateRouteEvidenceReport(report, routeAdmissionFor(report), COMMIT),
    /complete physical route coverage/u,
  );
});

test("rejects a single-runtime false-green physical admission", () => {
  const report = routeReport({ complete: true });
  report.coverage["node-24"].status = "disabled";
  report.coverage["node-24"].receiptDigests = {};
  report.coverage["node-24"].reason = "runtime worker evidence is unavailable";
  assert.throws(
    () => validateRouteEvidenceReport(report, routeAdmissionFor(report), COMMIT),
    /passed without full mandatory coverage/u,
  );
});

test("rejects runtime receipt reuse across Node 22 and Node 24", () => {
  const report = routeReport({ complete: true });
  const caseId = RELEASE_EVIDENCE_ROSTER_CASES[0].id;
  report.coverage["node-24"].receiptDigests[caseId] =
    report.coverage["node-22"].receiptDigests[caseId];
  assert.throws(
    () => validateRouteEvidenceReport(report, routeAdmissionFor(report), COMMIT),
    /runtime receipt digest is reused/u,
  );
});

test("rejects a runtime admission that replays a receipt under another runtime", () => {
  const report = routeReport({ complete: true });
  const admission = routeAdmissionFor(report);
  const first = admission.runtimeReceipts[0];
  const second = admission.runtimeReceipts[RELEASE_EVIDENCE_ROSTER_CASES.length];
  assert.ok(first);
  assert.ok(second);
  second.runtime = first.runtime;
  second.caseId = first.caseId;
  assert.throws(
    () => validateRouteEvidenceReport(report, admission, COMMIT),
    /repeats runtime receipt/u,
  );
});

test("rejects an enabled runtime with a self-declared case but no receipt digest", () => {
  const report = routeReport({ complete: true });
  const caseId = RELEASE_EVIDENCE_ROSTER_CASES[0].id;
  Reflect.deleteProperty(report.coverage["node-24"].receiptDigests, caseId);
  assert.throws(
    () => validateRouteEvidenceReport(report),
    /node-24 receipt digests do not cover the exact runtime roster/u,
  );
});

test("preserves a local conditional report without physical or native claims", () => {
  const validated = validateRouteEvidenceReport(routeReport());
  assert.equal(validated.physicalRouteClaims, 0);
  assert.equal(validated.nativeAccessibilityClaims, 0);
});

test("rejects a signed subset, an extra case, and stale roster or fixture digests", () => {
  assert.throws(
    () =>
      validateRouteEvidenceReport(
        routeReport({
          caseMutator: (cases) => cases.splice(0, 1),
        }),
      ),
    /exact mandatory roster/u,
  );
  assert.throws(
    () =>
      validateRouteEvidenceReport(
        routeReport({
          caseMutator: (cases) => cases.push({ ...cases[0], id: "unadmitted-extra" }),
        }),
      ),
    /exact mandatory roster/u,
  );
  assert.throws(
    () => validateRouteEvidenceReport(routeReport({ rosterDigest: "b".repeat(64) })),
    /roster digest is stale/u,
  );
  assert.throws(
    () => validateRouteEvidenceReport(routeReport({ fixtureDigest: "b".repeat(64) })),
    /fixture digest is stale/u,
  );
});

test("rejects zero native claims and incomplete full-matrix coverage", () => {
  assert.throws(
    () =>
      validateRouteEvidenceReport(
        routeReport({
          complete: true,
          caseMutator: (cases) => {
            const native = cases.find((item) => item.id === "accessibility-native-bridge");
            if (native !== undefined) native.observed.nativeClaim = false;
          },
          claims: {
            physicalRouteClaims: RELEASE_EVIDENCE_PHYSICAL_CASES.length,
            nativeAccessibilityClaims: 0,
          },
        }),
      ),
    /native accessibility claim count is not derived/u,
  );
  assert.throws(
    () =>
      validateRouteEvidenceReport(
        routeReport({
          complete: true,
          caseMutator: (cases) => {
            const target = cases.find((item) => item.id === "install-packed-install");
            if (target !== undefined) {
              target.status = "conditional";
              target.blocker = { nextCommand: "run authenticated release worker" };
              target.nextCommand = "run authenticated release worker";
            }
          },
        }),
      ),
    /passed without full mandatory coverage/u,
  );
});

test("requires every named workload and a bound evidence hash", () => {
  assert.deepEqual(RELEASE_EVIDENCE_WORKLOADS, [
    "no-op",
    "one-cell",
    "rows-1k",
    "rows-10k",
    "long-editor",
    "stream-append",
    "markdown-stream",
    "editor",
    "virtualized-10k",
    "idle",
    "stream",
    "parser-flood",
    "partial-writer",
  ]);
  const evidence = performanceEvidence();
  const diagnostic = buildReleaseEvidenceDiagnostic({
    performanceEvidence: evidence,
    routeReport: routeReport(),
  });
  assert.equal(diagnostic.status, "blocked");
  assert.equal(diagnostic.performance.status, "blocked");
  assert.equal(diagnostic.claims.dedicatedPerformance, false);

  const missing = performanceEvidence({
    requiredWorkloads: RELEASE_EVIDENCE_WORKLOADS.slice(1),
  });
  assert.throws(
    () => buildReleaseEvidenceDiagnostic({ performanceEvidence: missing }),
    /does not cover the required workloads/u,
  );
});

test("rejects unknown workloads and stale receipt bindings", () => {
  const evidence = performanceEvidence();
  const extraWorkloadReport = {
    ...evidence.report,
    measurements: [
      ...evidence.report.measurements,
      { workloadId: "unadmitted-workload", thresholdOutcome: "within-threshold" },
    ],
  };
  const unsignedExtraWorkload = {
    ...evidence,
    report: extraWorkloadReport,
    evidenceHash: undefined,
  };
  const extraWorkload = {
    ...unsignedExtraWorkload,
    evidenceHash: hashJson(unsignedExtraWorkload),
  };
  assert.throws(
    () => buildReleaseEvidenceDiagnostic({ performanceEvidence: extraWorkload }),
    /workload .* is not admitted/u,
  );

  const staleReceipt = {
    ...evidence,
    commit: COMMIT,
    evidenceHash: undefined,
  };
  staleReceipt.evidenceHash = hashJson(staleReceipt);
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        performanceEvidence: staleReceipt,
        performanceAdmission: performanceAdmissionFor(staleReceipt, {
          commit: "b".repeat(64),
        }),
        currentCommit: "b".repeat(64),
      }),
    /dedicated performance evidence\.commit is not bound to the admission commit/u,
  );

  const staleArtifact = "b".repeat(64);
  const staleArtifactEvidence = {
    ...evidence,
    environment: { ...evidence.environment, artifactHash: staleArtifact },
    artifactHash: staleArtifact,
    report: {
      ...evidence.report,
      evidence: { ...evidence.report.evidence, artifactHash: staleArtifact },
    },
    evidenceHash: undefined,
  };
  staleArtifactEvidence.evidenceHash = hashJson(staleArtifactEvidence);
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        performanceEvidence: staleArtifactEvidence,
        performanceAdmission: performanceAdmissionFor(staleArtifactEvidence, {
          artifactHash: evidence.artifactHash,
        }),
        currentCommit: COMMIT,
      }),
    /performance admission artifact binding is stale/u,
  );
});

test("required evidence refuses self-hashed receipts without an admission", () => {
  const evidence = performanceEvidence();
  const physical = buildReleaseEvidenceDiagnostic({
    routeReport: routeReport({ complete: true }),
    performanceEvidence: evidence,
    requirePhysical: true,
  });
  assert.equal(physical.status, "blocked");
  assert.deepEqual(physical.claims, {
    physicalRouteClaims: 0,
    dedicatedPerformance: false,
  });
  assert.match(physical.route.reason, /authenticated release admission is configured/u);

  const dedicated = buildReleaseEvidenceDiagnostic({
    routeReport: routeReport({ complete: true }),
    performanceEvidence: evidence,
    requireDedicated: true,
  });
  assert.equal(dedicated.status, "blocked");
  assert.deepEqual(dedicated.claims, {
    physicalRouteClaims: 0,
    dedicatedPerformance: false,
  });
  assert.match(dedicated.performance.reason, /authenticated release admission is configured/u);
});

test("rejects forged admissions and exact-matrix mismatches", () => {
  const report = routeReport({ complete: true });
  const routeAdmission = {
    schemaVersion: 1,
    ticket: "P4-02",
    kind: "physical-route",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: COMMIT,
    fixtureDigest: RELEASE_EVIDENCE_FIXTURE_DIGEST,
    rosterVersion: RELEASE_EVIDENCE_ROSTER_VERSION,
    rosterDigest: RELEASE_EVIDENCE_ROSTER_DIGEST,
    specRevision: SPEC_REVISION,
    testDate: "2026-08-20",
    nativeAccessibilityClaims: 2,
    reportDigest: canonicalHash(report),
    cases: [
      {
        id: "terminal-wrong-target",
        platform: "linux",
        architecture: "x64",
        route: "posix-pty",
        evidenceDigest: DIGEST,
      },
    ],
    runtimeReceipts: routeAdmissionFor(report).runtimeReceipts,
    signature: "a".repeat(64),
  };
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        routeReport: report,
        routeAdmission,
        currentCommit: COMMIT,
      }),
    /exact physical roster/u,
  );

  const evidence = performanceEvidence();
  const performanceAdmission = performanceAdmissionFor(evidence);
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        performanceEvidence: evidence,
        performanceAdmission,
        currentCommit: COMMIT,
      }),
    /signature is invalid/u,
  );
});

test("rejects authenticated evidence replayed after the checkout commit changes", () => {
  const report = routeReport({ complete: true });
  const routeAdmission = {
    schemaVersion: 1,
    ticket: "P4-02",
    kind: "physical-route",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: COMMIT,
    fixtureDigest: RELEASE_EVIDENCE_FIXTURE_DIGEST,
    rosterVersion: RELEASE_EVIDENCE_ROSTER_VERSION,
    rosterDigest: RELEASE_EVIDENCE_ROSTER_DIGEST,
    specRevision: SPEC_REVISION,
    testDate: "2026-08-20",
    nativeAccessibilityClaims: 2,
    reportDigest: canonicalHash(report),
    cases: RELEASE_EVIDENCE_PHYSICAL_CASES.map((expected) => ({
      id: expected.id,
      platform: expected.platform,
      architecture: expected.architecture,
      route: expected.route,
      evidenceDigest: DIGEST,
    })),
    runtimeReceipts: routeAdmissionFor(report).runtimeReceipts,
    signature: "a".repeat(64),
  };
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        routeReport: report,
        routeAdmission,
        currentCommit: "b".repeat(64),
      }),
    /commit is stale for the current checkout/u,
  );
  const evidence = performanceEvidence();
  const performanceAdmission = performanceAdmissionFor(evidence);
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        performanceEvidence: evidence,
        performanceAdmission,
        currentCommit: "b".repeat(64),
      }),
    /commit is stale for the current checkout/u,
  );
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        performanceEvidence: evidence,
        performanceAdmission,
      }),
    /requires a trusted current commit binding/u,
  );
});

test("writes a fail-closed diagnostic from the CLI", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-evidence-"));
  try {
    const output = join(root, "diagnostic.json");
    const result = spawnSync(
      process.execPath,
      ["scripts/sytui/release-evidence-gate.mjs", "--output", output],
      { cwd: join(import.meta.dirname, "../.."), encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.equal(existsSync(output), true);
    assert.equal(JSON.parse(readFileSync(output, "utf8")).status, "blocked");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

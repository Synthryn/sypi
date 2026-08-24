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

const SPEC_REVISION = "sytui.core:0.5";
const DIGEST = "a".repeat(64);

function routeCase(overrides = {}) {
  return {
    id: "terminal-linux-x64-pty",
    matrix: "terminal",
    status: "conditional",
    match: true,
    evidenceDigest: DIGEST,
    nextCommand: "run authenticated route worker",
    blocker: { nextCommand: "run authenticated route worker" },
    observed: {
      routeObserved: false,
      ptyObserved: false,
      physicalClaim: false,
      coverageObserved: false,
      capabilityDisabled: true,
      receipt: {
        status: "skipped",
        state: "unknown",
        physicalRouteClaim: false,
        specRevision: SPEC_REVISION,
      },
    },
    ...overrides,
  };
}

function routeReport(cases = [routeCase()], overrides = {}) {
  return {
    schemaVersion: 1,
    fixtureDigest: DIGEST,
    testDate: "2026-08-20",
    specRevision: SPEC_REVISION,
    status: "conditional",
    failClosed: true,
    cases,
    claims: { physicalRouteClaims: 0 },
    blockers: [{ id: "route", nextCommand: "run authenticated route worker" }],
    ...overrides,
  };
}

function passedPhysicalRouteCase() {
  return routeCase({
    status: "passed",
    blocker: null,
    nextCommand: "none",
    observed: {
      routeObserved: true,
      ptyObserved: true,
      physicalClaim: true,
      coverageObserved: true,
      capabilityDisabled: false,
      receipt: {
        status: "observed",
        state: "observed",
        physicalRouteClaim: true,
        specRevision: SPEC_REVISION,
      },
    },
  });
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
    commit: "a".repeat(64),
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

test("accepts only a receipt-backed physical route claim", () => {
  const report = routeReport();
  const validated = validateRouteEvidenceReport(report);
  assert.equal(validated.physicalRouteClaims, 0);

  const claimedCase = passedPhysicalRouteCase();
  const claimed = validateRouteEvidenceReport(
    routeReport([claimedCase], {
      status: "passed",
      claims: { physicalRouteClaims: 1 },
      blockers: [],
    }),
  );
  assert.equal(claimed.physicalRouteClaims, 0);
  const diagnostic = buildReleaseEvidenceDiagnostic({
    routeReport: routeReport([claimedCase], {
      status: "passed",
      claims: { physicalRouteClaims: 1 },
      blockers: [],
    }),
    performanceEvidence: performanceEvidence(),
  });
  assert.equal(diagnostic.status, "blocked");
  assert.equal(diagnostic.claims.physicalRouteClaims, 0);
  assert.equal(diagnostic.claims.dedicatedPerformance, false);
});

test("rejects a report that counts a forged or stale physical claim", () => {
  assert.throws(
    () =>
      validateRouteEvidenceReport(routeReport([routeCase({ observed: { physicalClaim: true } })])),
    /unadmitted physical route claim/u,
  );
  assert.throws(
    () =>
      validateRouteEvidenceReport(routeReport([routeCase()], { status: "passed", blockers: [] })),
    /passed while a case was not passed/u,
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
    commit: "a".repeat(64),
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
        currentCommit: "a".repeat(64),
      }),
    /performance admission artifact binding is stale/u,
  );
});

test("required evidence refuses self-hashed receipts without an admission", () => {
  const routeReportValue = routeReport([passedPhysicalRouteCase()], {
    status: "passed",
    claims: { physicalRouteClaims: 1 },
    blockers: [],
  });
  const evidence = performanceEvidence();

  const physical = buildReleaseEvidenceDiagnostic({
    routeReport: routeReportValue,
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
    routeReport: routeReportValue,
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

test("rejects forged admission envelopes and exact-matrix mismatches", () => {
  const claimedCase = passedPhysicalRouteCase();
  const report = routeReport([claimedCase], {
    status: "passed",
    claims: { physicalRouteClaims: 1 },
    blockers: [],
  });
  const routeAdmission = {
    schemaVersion: 1,
    ticket: "P4-02",
    kind: "physical-route",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: "a".repeat(64),
    fixtureDigest: DIGEST,
    specRevision: SPEC_REVISION,
    testDate: "2026-08-20",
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
    signature: "a".repeat(64),
  };
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        routeReport: report,
        routeAdmission,
        currentCommit: "a".repeat(64),
      }),
    /exact physical cases/u,
  );

  const evidence = performanceEvidence();
  const performanceAdmission = {
    schemaVersion: 1,
    ticket: "P4-04",
    kind: "dedicated-performance",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: "a".repeat(64),
    environmentId: evidence.environment.environmentId,
    manifestHash: evidence.manifestHash,
    artifactHash: evidence.artifactHash,
    evidenceDigest: canonicalHash(evidence),
    reportDigest: canonicalHash(evidence.report),
    workloads: [...RELEASE_EVIDENCE_WORKLOADS],
    signature: "a".repeat(64),
  };
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        performanceEvidence: evidence,
        performanceAdmission,
        currentCommit: "a".repeat(64),
      }),
    /signature is invalid/u,
  );
});

test("rejects authenticated evidence replayed after the checkout commit changes", () => {
  const claimedCase = passedPhysicalRouteCase();
  const route = routeReport([claimedCase], {
    status: "passed",
    claims: { physicalRouteClaims: 1 },
    blockers: [],
  });
  const routeAdmission = {
    schemaVersion: 1,
    ticket: "P4-02",
    kind: "physical-route",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: "a".repeat(64),
    fixtureDigest: DIGEST,
    specRevision: SPEC_REVISION,
    testDate: "2026-08-20",
    reportDigest: canonicalHash(route),
    cases: [
      {
        id: claimedCase.id,
        platform: "linux",
        architecture: "x64",
        route: "posix-pty",
        evidenceDigest: DIGEST,
      },
    ],
    signature: "a".repeat(64),
  };
  assert.throws(
    () =>
      buildReleaseEvidenceDiagnostic({
        routeReport: route,
        routeAdmission,
        currentCommit: "b".repeat(64),
      }),
    /commit is stale for the current checkout/u,
  );

  const evidence = performanceEvidence();
  const performanceAdmission = {
    schemaVersion: 1,
    ticket: "P4-04",
    kind: "dedicated-performance",
    algorithm: "ed25519",
    issuer: "sytui-controlled-release-admission",
    keyId: "sytui-control-plane-root-01",
    commit: "a".repeat(64),
    environmentId: evidence.environment.environmentId,
    manifestHash: evidence.manifestHash,
    artifactHash: evidence.artifactHash,
    evidenceDigest: canonicalHash(evidence),
    reportDigest: canonicalHash(evidence.report),
    workloads: [...RELEASE_EVIDENCE_WORKLOADS],
    signature: "a".repeat(64),
  };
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

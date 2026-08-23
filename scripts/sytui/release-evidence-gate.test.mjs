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
    specRevision: SPEC_REVISION,
    status: "conditional",
    failClosed: true,
    cases,
    claims: { physicalRouteClaims: 0 },
    blockers: [{ id: "route", nextCommand: "run authenticated route worker" }],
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

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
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

  const claimedCase = routeCase({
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
  const claimed = validateRouteEvidenceReport(
    routeReport([claimedCase], {
      status: "passed",
      claims: { physicalRouteClaims: 1 },
      blockers: [],
    }),
  );
  assert.equal(claimed.physicalRouteClaims, 1);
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
  const evidence = performanceEvidence();
  const diagnostic = buildReleaseEvidenceDiagnostic({
    performanceEvidence: evidence,
    routeReport: routeReport(),
  });
  assert.equal(diagnostic.status, "blocked");
  assert.equal(diagnostic.performance.status, "passed");
  assert.equal(diagnostic.claims.dedicatedPerformance, true);

  const missing = performanceEvidence({
    requiredWorkloads: RELEASE_EVIDENCE_WORKLOADS.slice(1),
  });
  assert.throws(
    () => buildReleaseEvidenceDiagnostic({ performanceEvidence: missing }),
    /does not cover the required workloads/u,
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

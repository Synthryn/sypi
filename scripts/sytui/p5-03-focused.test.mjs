import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { computeManifestDigest } from "../../packages/sytui-spec/src/manifest.ts";
import {
  evaluateDefects,
  evaluateReleaseCandidates,
  verifyTrustedManifest,
} from "./p5-03-focused.mjs";

const FIXTURE = JSON.parse(
  readFileSync(new URL("./fixtures/p5-03/second-consumer-report.json", import.meta.url), "utf8"),
);
const MANIFEST = verifyTrustedManifest(
  JSON.parse(readFileSync(new URL("../../spec/sytui/manifest.json", import.meta.url), "utf8")),
);

function bindCurrentManifest(report) {
  const bound = structuredClone(report);
  const identity = {
    contractId: MANIFEST.contractId,
    contractRevision: MANIFEST.revision,
    manifestDigest: MANIFEST.manifestDigest,
    semanticHash: MANIFEST.semanticHash,
  };
  for (const candidate of bound.candidates ?? []) {
    if (candidate !== null && typeof candidate === "object" && !Array.isArray(candidate)) {
      Object.assign(candidate, identity);
    }
  }
  return bound;
}

function readyReport() {
  const report = bindCurrentManifest(FIXTURE);
  report.consumer.status = "passed";
  for (const candidate of report.candidates) {
    candidate.tiers.D[0].status = "passed";
  }
  report.prerequisites.independentConformance = {
    status: "verified",
    independent: true,
    reportId: "p5-02-independent-oracle",
  };
  report.prerequisites.externalRoutes = {
    status: "verified",
    cells: [{ id: "linux-x64-pty", receiptId: "route-receipt-001", status: "passed" }],
  };
  return report;
}

test("blocks the preparation fixture without claiming a release", () => {
  const receipt = evaluateReleaseCandidates(bindCurrentManifest(FIXTURE));

  assert.equal(receipt.ticket, "P5-03");
  assert.equal(receipt.status, "blocked");
  assert.equal(receipt.failClosed, true);
  assert.equal(receipt.releaseAccepted, false);
  assert.deepEqual(
    receipt.blockers.map((entry) => entry.code),
    [
      "SECOND_CONSUMER_NOT_READY",
      "TIER_D_CELL_NOT_PASSED",
      "TIER_D_CELL_NOT_PASSED",
      "INDEPENDENT_CONFORMANCE_REQUIRED",
      "EXTERNAL_ROUTES_REQUIRED",
    ],
  );
});

test("blocks a conditional second consumer before release review", () => {
  const report = readyReport();
  report.consumer.status = "conditional";

  const receipt = evaluateReleaseCandidates(report);

  assert.equal(receipt.status, "blocked");
  assert.equal(receipt.failClosed, true);
  assert.equal(receipt.releaseAccepted, false);
  assert.deepEqual(
    receipt.blockers.map((entry) => entry.code),
    ["SECOND_CONSUMER_NOT_READY"],
  );
});

test("requires both independent conformance and external route prerequisites", () => {
  const report = readyReport();
  report.prerequisites.externalRoutes.status = "unavailable";

  const receipt = evaluateReleaseCandidates(report);

  assert.equal(receipt.status, "blocked");
  assert.deepEqual(
    receipt.blockers.map((entry) => entry.code),
    ["EXTERNAL_ROUTES_REQUIRED"],
  );

  report.prerequisites.externalRoutes.status = "verified";
  report.prerequisites.independentConformance.status = "unavailable";
  assert.deepEqual(
    evaluateReleaseCandidates(report).blockers.map((entry) => entry.code),
    ["INDEPENDENT_CONFORMANCE_REQUIRED"],
  );
});

test("never accepts conditional or unavailable prerequisite receipts", () => {
  for (const status of ["conditional", "unavailable"]) {
    const conformanceReport = readyReport();
    conformanceReport.prerequisites.independentConformance.status = status;
    conformanceReport.releaseAccepted = true;

    const conformanceReceipt = evaluateReleaseCandidates(conformanceReport);
    assert.equal(conformanceReceipt.status, "blocked");
    assert.equal(conformanceReceipt.releaseAccepted, false);
    assert.ok(
      conformanceReceipt.blockers.some(
        (entry) => entry.code === "INDEPENDENT_CONFORMANCE_REQUIRED",
      ),
    );

    const routeReport = readyReport();
    routeReport.prerequisites.externalRoutes.status = status;
    const routeReceipt = evaluateReleaseCandidates(routeReport);
    assert.equal(routeReceipt.status, "blocked");
    assert.equal(routeReceipt.releaseAccepted, false);
    assert.ok(routeReceipt.blockers.some((entry) => entry.code === "EXTERNAL_ROUTES_REQUIRED"));
  }
});

test("rejects duplicate support and route evidence ids", () => {
  const report = readyReport();
  report.candidates[0].tiers.D.push({ ...report.candidates[0].tiers.D[0] });
  report.prerequisites.externalRoutes.cells.push({
    ...report.prerequisites.externalRoutes.cells[0],
  });

  const receipt = evaluateReleaseCandidates(report);

  assert.equal(receipt.status, "blocked");
  assert.equal(receipt.releaseAccepted, false);
  assert.ok(receipt.blockers.some((entry) => entry.code === "TIER_D_CELL_ID_DUPLICATE"));
  assert.ok(receipt.blockers.some((entry) => entry.code === "EXTERNAL_ROUTES_REQUIRED"));
});

test("requires a valid contract age and a named consumer receipt", () => {
  const report = readyReport();
  report.candidates[0].contractUnchangedDays = Number.NaN;
  delete report.consumer.id;

  const receipt = evaluateReleaseCandidates(report);

  assert.equal(receipt.status, "blocked");
  assert.equal(receipt.releaseAccepted, false);
  assert.ok(receipt.blockers.some((entry) => entry.code === "CONTRACT_WINDOW_INVALID"));
  assert.ok(receipt.blockers.some((entry) => entry.code === "SECOND_CONSUMER_NOT_READY"));
});

test("requires each candidate to bind the trusted current SyTUI manifest", () => {
  const cases = [
    ["contractId", "other.contract", "CONTRACT_ID_MISMATCH"],
    ["contractRevision", "0.1", "CONTRACT_REVISION_MISMATCH"],
    ["contractRevision", "arbitrary", "CONTRACT_REVISION_MISMATCH"],
    ["manifestDigest", "f".repeat(64), "CONTRACT_MANIFEST_DIGEST_MISMATCH"],
    ["semanticHash", "e".repeat(64), "CONTRACT_SEMANTIC_HASH_MISMATCH"],
  ];
  for (const [field, value, code] of cases) {
    const report = readyReport();
    report.candidates[0][field] = value;

    const receipt = evaluateReleaseCandidates(report);

    assert.equal(receipt.status, "blocked");
    assert.equal(receipt.releaseAccepted, false);
    assert.ok(receipt.blockers.some((entry) => entry.code === code));
  }
});

test("rejects stale and self-consistent untrusted manifests", () => {
  const stale = structuredClone(MANIFEST);
  stale.manifestDigest = "f".repeat(64);
  assert.throws(
    () => verifyTrustedManifest(stale),
    /p5-03: trusted SyTUI manifest is untrusted \(SYTUI_HASH_MISMATCH\)/u,
  );

  const forged = structuredClone(MANIFEST);
  forged.artifactDigests.compatibilityMatrix = "e".repeat(64);
  forged.manifestDigest = computeManifestDigest(forged);
  assert.throws(
    () => verifyTrustedManifest(forged),
    /p5-03: trusted SyTUI manifest is untrusted \(SYTUI_HASH_MISMATCH\)/u,
  );
});

test("returns a review-only result once preparation inputs are complete", () => {
  const receipt = evaluateReleaseCandidates(readyReport());

  assert.equal(receipt.status, "ready-for-review");
  assert.equal(receipt.releaseAccepted, false);
  assert.deepEqual(receipt.candidateIds, ["release-candidate-1", "release-candidate-2"]);
  assert.equal(receipt.prerequisites.independentConformance.verified, true);
  assert.equal(receipt.prerequisites.externalRoutes.verified, true);
  assert.equal(receipt.blockers.length, 0);
});

test("blocks active severity-0 and severity-1 defects by required class", () => {
  const report = readyReport();
  report.candidates[0].defects = [
    { id: "security-001", class: "security", severity: 0, status: "open" },
    { id: "restore-001", class: "restoration", severity: "S1", status: "reopened" },
    { id: "old-001", class: "correctness", severity: 1, status: "resolved" },
  ];

  const receipt = evaluateReleaseCandidates(report);

  assert.equal(receipt.status, "blocked");
  assert.deepEqual(
    receipt.blockers.map((entry) => entry.code),
    ["DEFECT_SEVERITY_0", "DEFECT_SEVERITY_1"],
  );
  assert.deepEqual(receipt.candidates[0].defects.counts, {
    total: 3,
    active: 2,
    severity0: 1,
    severity1: 1,
  });
});

test("fails closed for malformed candidates and unknown defect severity", () => {
  const report = readyReport();
  report.candidates[0].defects = [
    { id: "bad-001", class: "security", severity: "critical", status: "open" },
  ];
  delete report.candidates[1].tiers;

  const receipt = evaluateReleaseCandidates(report);

  assert.equal(receipt.status, "blocked");
  assert.equal(receipt.failClosed, true);
  assert.ok(receipt.blockers.some((entry) => entry.code === "DEFECT_SEVERITY_INVALID"));
  assert.ok(receipt.blockers.some((entry) => entry.code === "TIERS_MISSING"));
});

test("evaluates every defect class without hashing or mutating input", () => {
  const defects = [
    { id: "correctness-1", class: "correctness", severity: 2, status: "open" },
    { id: "restoration-1", class: "restoration", severity: 2, status: "closed" },
    { id: "security-1", class: "security", severity: 3, status: "resolved" },
    { id: "accessibility-1", class: "accessibility-claim", severity: 2, status: "open" },
    { id: "packaging-1", class: "packaging", severity: 3, status: "open" },
    { id: "data-loss-1", class: "data-loss", severity: 2, status: "open" },
  ];
  const before = structuredClone(defects);

  const result = evaluateDefects(defects, "release-candidate-1");

  assert.deepEqual(defects, before);
  assert.equal(result.blockers.length, 0);
  assert.deepEqual(result.byClass, {
    correctness: 1,
    restoration: 1,
    security: 1,
    "accessibility-claim": 1,
    packaging: 1,
    "data-loss": 1,
  });
});

test("CLI emits a fail-closed receipt and exit code for blocked preparation", () => {
  const output = mkdtempSync(join(tmpdir(), "sytui-p5-03-focused-"));
  try {
    const reportPath = join(output, "second-consumer-report.json");
    writeFileSync(reportPath, JSON.stringify(bindCurrentManifest(FIXTURE)));
    const outputPath = join(output, "release-candidate.json");
    const result = spawnSync(
      process.execPath,
      ["scripts/sytui/p5-03-focused.mjs", "--report", reportPath, "--output", outputPath],
      { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8" },
    );

    assert.equal(result.status, 2);
    assert.equal(result.stderr, "");
    assert.equal(JSON.parse(result.stdout).status, "blocked");
    assert.equal(JSON.parse(readFileSync(outputPath, "utf8")).releaseAccepted, false);
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
});

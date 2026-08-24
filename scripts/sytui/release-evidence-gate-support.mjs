import { createHash } from "node:crypto";

import { validatePerformanceAdmission } from "./release-evidence-admission.mjs";

export const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
export const SPEC_REVISION_PATTERN =
  /^(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,62}\/)?[A-Za-z0-9][A-Za-z0-9._:-]{0,127}:(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
export const RELEASE_EVIDENCE_SCHEMA = 1;
export const ROUTE_STATUSES = new Set(["conditional", "failed", "passed", "unavailable"]);
export const REQUIRED_PERFORMANCE_WORKLOADS = Object.freeze([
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

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

export function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

export function requireDigest(value, label) {
  const digest = requireString(value, label);
  if (!SHA256_PATTERN.test(digest)) throw new Error(`${label} must be a SHA-256 digest`);
  return digest;
}

export function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function validatePerformanceReport(value, admission = null, currentCommit = null) {
  const receipt = requireRecord(value, "dedicated performance evidence");
  if (receipt.schemaVersion !== 1 || receipt.ticket !== "P4-04") {
    throw new Error("dedicated performance evidence schema or ticket is unsupported");
  }
  const environment = requireRecord(receipt.environment, "dedicated performance environment");
  requireString(environment.environmentId, "dedicated performance environment.environmentId");
  requireDigest(environment.artifactHash, "dedicated performance environment.artifactHash");
  requireDigest(environment.routeHash, "dedicated performance environment.routeHash");
  requireString(environment.runtime, "dedicated performance environment.runtime");
  const artifactHash = requireDigest(receipt.artifactHash, "dedicated performance artifactHash");
  const manifestHash = requireDigest(receipt.manifestHash, "dedicated performance manifestHash");
  if (artifactHash !== environment.artifactHash) {
    throw new Error("dedicated performance artifact is not bound to its environment");
  }
  if (!Array.isArray(receipt.requiredWorkloads)) {
    throw new Error("dedicated performance evidence has no required workload list");
  }
  if (
    JSON.stringify(
      [...receipt.requiredWorkloads].toSorted((left, right) =>
        String(left).localeCompare(String(right)),
      ),
    ) !==
    JSON.stringify(
      [...REQUIRED_PERFORMANCE_WORKLOADS].toSorted((left, right) => left.localeCompare(right)),
    )
  ) {
    throw new Error("dedicated performance evidence does not cover the required workloads");
  }
  const report = requireRecord(receipt.report, "dedicated performance report");
  if (
    report.dedicatedHost !== true ||
    report.thresholdsEnforced !== true ||
    report.timing?.status !== "enforced" ||
    report.gate?.outcome !== "passed" ||
    report.evidence?.status !== "accepted"
  ) {
    throw new Error("dedicated performance report did not pass an enforced timing gate");
  }
  if (
    report.evidence.manifestHash !== manifestHash ||
    report.evidence.artifactHash !== artifactHash
  ) {
    throw new Error("dedicated performance report evidence is not bound to its receipt");
  }
  if (report.evidence.environmentId !== environment.environmentId) {
    throw new Error("dedicated performance report environment binding is stale");
  }
  if (!Array.isArray(report.measurements)) {
    throw new Error("dedicated performance report has no measurements");
  }
  const measurements = new Map();
  for (const [index, measurement] of report.measurements.entries()) {
    const item = requireRecord(measurement, `dedicated performance measurement ${index}`);
    const workloadId = requireString(
      item.workloadId,
      `dedicated performance measurement ${index}.workloadId`,
    );
    if (!REQUIRED_PERFORMANCE_WORKLOADS.includes(workloadId))
      throw new Error(`dedicated performance workload ${workloadId} is not admitted`);
    if (measurements.has(workloadId))
      throw new Error(`dedicated performance repeats workload ${workloadId}`);
    measurements.set(workloadId, item);
    if (item.thresholdOutcome !== "within-threshold") {
      throw new Error(`dedicated performance workload ${workloadId} is outside its threshold`);
    }
  }
  for (const workload of REQUIRED_PERFORMANCE_WORKLOADS) {
    if (!measurements.has(workload))
      throw new Error(`dedicated performance is missing ${workload}`);
  }
  const unsignedReceipt = { ...receipt, evidenceHash: undefined };
  if (receipt.evidenceHash !== hashJson(unsignedReceipt)) {
    throw new Error("dedicated performance evidence hash is invalid");
  }
  if (admission === null) {
    return Object.freeze({
      status: "blocked",
      environmentId: environment.environmentId,
      reason: "dedicated performance claim has no authenticated release admission",
    });
  }
  validatePerformanceAdmission(
    admission,
    receipt,
    environment,
    report,
    REQUIRED_PERFORMANCE_WORKLOADS,
    currentCommit,
  );
  return Object.freeze({ status: "passed", environmentId: environment.environmentId });
}

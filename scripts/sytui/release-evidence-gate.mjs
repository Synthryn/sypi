#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  validatePerformanceAdmission,
  validateRouteAdmission,
} from "./release-evidence-admission.mjs";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SPEC_REVISION_PATTERN =
  /^(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,62}\/)?[A-Za-z0-9][A-Za-z0-9._:-]{0,127}:(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const RELEASE_EVIDENCE_SCHEMA = 1;
const ROUTE_STATUSES = new Set(["conditional", "failed", "passed", "unavailable"]);
const REQUIRED_PERFORMANCE_WORKLOADS = Object.freeze([
  "editor",
  "parser-flood",
  "partial-writer",
  "idle",
  "rows-1k",
  "rows-10k",
]);

export const RELEASE_EVIDENCE_OUTPUT_SCHEMA = RELEASE_EVIDENCE_SCHEMA;
export const RELEASE_EVIDENCE_WORKLOADS = REQUIRED_PERFORMANCE_WORKLOADS;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requireDigest(value, label) {
  const digest = requireString(value, label);
  if (!SHA256_PATTERN.test(digest)) throw new Error(`${label} must be a SHA-256 digest`);
  return digest;
}

function readJson(path, label) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `${label} is malformed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function hashJson(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function routeClaimed(caseValue, specRevision) {
  if (
    caseValue.matrix !== "terminal" ||
    caseValue.status !== "passed" ||
    caseValue.match !== true
  ) {
    return false;
  }
  const observed = requireRecord(caseValue.observed, `route case ${caseValue.id}.observed`);
  const receipt = requireRecord(observed.receipt, `route case ${caseValue.id}.observed.receipt`);
  return (
    observed.routeObserved === true &&
    observed.ptyObserved === true &&
    observed.physicalClaim === true &&
    observed.coverageObserved === true &&
    observed.capabilityDisabled === false &&
    receipt.status === "observed" &&
    receipt.state === "observed" &&
    receipt.physicalRouteClaim === true &&
    receipt.specRevision === specRevision
  );
}

function validateRouteCase(caseValue, index, specRevision) {
  const item = requireRecord(caseValue, `route case ${index}`);
  const id = requireString(item.id, `route case ${index}.id`);
  if (!ROUTE_STATUSES.has(item.status)) throw new Error(`route case ${id} has an unknown status`);
  if (typeof item.match !== "boolean") throw new Error(`route case ${id}.match must be boolean`);
  requireDigest(item.evidenceDigest, `route case ${id}.evidenceDigest`);
  if (item.status === "passed" && item.match !== true) {
    throw new Error(`route case ${id} passed without matching its oracle`);
  }
  if (item.status !== "passed") {
    const blocker = requireRecord(item.blocker, `route case ${id}.blocker`);
    requireString(blocker.nextCommand ?? item.nextCommand, `route case ${id}.nextCommand`);
  }
  if (item.matrix === "terminal") {
    const observed = requireRecord(item.observed, `route case ${id}.observed`);
    if (observed.physicalClaim === true && !routeClaimed(item, specRevision)) {
      throw new Error(`route case ${id} has an unadmitted physical route claim`);
    }
  }
  return id;
}

export function validateRouteEvidenceReport(value, admission = null) {
  const report = requireRecord(value, "route evidence report");
  if (report.schemaVersion !== 1 || report.failClosed !== true) {
    throw new Error("route evidence report is not a fail-closed schema 1 report");
  }
  if (!ROUTE_STATUSES.has(report.status)) {
    throw new Error("route evidence report has an unknown status");
  }
  const specRevision = requireString(report.specRevision, "route evidence report.specRevision");
  if (!SPEC_REVISION_PATTERN.test(specRevision)) {
    throw new Error("route evidence report.specRevision is invalid");
  }
  if (!Array.isArray(report.cases) || report.cases.length === 0) {
    throw new Error("route evidence report has no cases");
  }
  const ids = new Set();
  for (const [index, caseValue] of report.cases.entries()) {
    const id = validateRouteCase(caseValue, index, specRevision);
    if (ids.has(id)) throw new Error(`route evidence report repeats case ${id}`);
    ids.add(id);
  }
  const claims = requireRecord(report.claims, "route evidence report.claims");
  if (!Number.isSafeInteger(claims.physicalRouteClaims) || claims.physicalRouteClaims < 0) {
    throw new Error("route evidence report physical claim count is invalid");
  }
  const physicalRouteClaims = report.cases.filter((item) =>
    routeClaimed(item, specRevision),
  ).length;
  if (claims.physicalRouteClaims !== physicalRouteClaims) {
    throw new Error("route evidence report physical claim count is not derived from receipts");
  }
  if (report.status === "passed" && report.cases.some((item) => item.status !== "passed")) {
    throw new Error("route evidence report passed while a case was not passed");
  }
  if (report.status === "passed" && report.blockers?.length !== 0) {
    throw new Error("route evidence report passed with blockers");
  }
  if (physicalRouteClaims > 0) {
    if (admission === null) {
      return Object.freeze({
        status: "blocked",
        physicalRouteClaims: 0,
        caseCount: report.cases.length,
        reason: "physical route claim has no authenticated release admission",
      });
    }
    validateRouteAdmission(
      admission,
      report,
      report.cases.filter((item) => routeClaimed(item, specRevision)),
    );
  }
  return Object.freeze({
    status: report.status,
    physicalRouteClaims,
    caseCount: report.cases.length,
  });
}

function validatePerformanceReport(value, admission = null) {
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
  );
  return Object.freeze({ status: "passed", environmentId: environment.environmentId });
}

function blockedEvidence(kind, nextCommand) {
  return Object.freeze({
    status: "blocked",
    reason: `${kind} evidence is unavailable; no claim is admitted`,
    nextCommand,
  });
}

function blockedWithoutAdmission(kind, nextCommand) {
  return Object.freeze({
    status: "blocked",
    reason: `${kind} evidence is unavailable; no authenticated release admission is configured`,
    nextCommand,
  });
}

export function buildReleaseEvidenceDiagnostic({
  routeReport = null,
  performanceEvidence = null,
  routeAdmission = null,
  performanceAdmission = null,
  requirePhysical = false,
  requireDedicated = false,
} = {}) {
  const route =
    routeReport === null
      ? blockedEvidence(
          "physical route",
          "run the authenticated route worker and provide its receipt",
        )
      : requirePhysical && routeAdmission === null
        ? blockedWithoutAdmission(
            "physical route",
            "provide the authenticated route worker receipt and release admission",
          )
        : validateRouteEvidenceReport(routeReport, routeAdmission);
  const performance =
    performanceEvidence === null
      ? blockedEvidence("dedicated performance", "provision the trusted dedicated host and signer")
      : requireDedicated && performanceAdmission === null
        ? blockedWithoutAdmission(
            "dedicated performance",
            "provide the trusted dedicated host receipt and release admission",
          )
        : validatePerformanceReport(performanceEvidence, performanceAdmission);
  const blockers = [];
  if (route.status !== "passed" || route.physicalRouteClaims === 0) {
    blockers.push("physical route evidence remains conditional");
  }
  if (performance.status !== "passed")
    blockers.push("dedicated performance evidence remains blocked");
  if (requirePhysical && route.physicalRouteClaims === 0) {
    blockers.push("required physical route evidence is missing");
  }
  if (requireDedicated && performance.status !== "passed") {
    blockers.push("required dedicated performance evidence is missing");
  }
  return Object.freeze({
    schemaVersion: RELEASE_EVIDENCE_SCHEMA,
    ticket: "SYTUI-RELEASE-EVIDENCE",
    failClosed: true,
    status: blockers.length === 0 ? "passed" : "blocked",
    route,
    performance,
    claims: Object.freeze({
      physicalRouteClaims: route.physicalRouteClaims ?? 0,
      dedicatedPerformance: performance.status === "passed",
    }),
    blockers: Object.freeze(blockers),
    nextCommand: blockers[0] ?? "none",
  });
}

function parseArguments(args) {
  let routeReportPath = null;
  let performanceEvidencePath = null;
  let routeAdmissionPath = null;
  let performanceAdmissionPath = null;
  let outputPath = null;
  let requirePhysical = false;
  let requireDedicated = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const value = args[index + 1];
    if (argument === "--") continue;
    if (argument === "--route-report") routeReportPath = resolve(requireString(value, argument));
    else if (argument === "--route-admission")
      routeAdmissionPath = resolve(requireString(value, argument));
    else if (argument === "--performance-evidence")
      performanceEvidencePath = resolve(requireString(value, argument));
    else if (argument === "--performance-admission")
      performanceAdmissionPath = resolve(requireString(value, argument));
    else if (argument === "--output") outputPath = resolve(requireString(value, argument));
    else if (argument === "--require-physical") requirePhysical = true;
    else if (argument === "--require-dedicated") requireDedicated = true;
    else throw new Error(`unknown option ${argument}`);
    if (argument !== "--require-physical" && argument !== "--require-dedicated") index += 1;
  }
  return {
    performanceAdmissionPath,
    performanceEvidencePath,
    requireDedicated,
    requirePhysical,
    routeAdmissionPath,
    routeReportPath,
    outputPath,
  };
}

export async function main(args = process.argv.slice(2)) {
  const parsed = parseArguments(args);
  let diagnostic;
  try {
    diagnostic = buildReleaseEvidenceDiagnostic({
      performanceEvidence:
        parsed.performanceEvidencePath === null
          ? null
          : readJson(parsed.performanceEvidencePath, "dedicated performance evidence"),
      performanceAdmission:
        parsed.performanceAdmissionPath === null
          ? null
          : readJson(parsed.performanceAdmissionPath, "dedicated performance admission"),
      requireDedicated: parsed.requireDedicated,
      requirePhysical: parsed.requirePhysical,
      routeReport:
        parsed.routeReportPath === null
          ? null
          : readJson(parsed.routeReportPath, "route evidence report"),
      routeAdmission:
        parsed.routeAdmissionPath === null
          ? null
          : readJson(parsed.routeAdmissionPath, "route admission"),
    });
  } catch (error) {
    diagnostic = {
      schemaVersion: RELEASE_EVIDENCE_SCHEMA,
      ticket: "SYTUI-RELEASE-EVIDENCE",
      failClosed: true,
      status: "failed",
      claims: { physicalRouteClaims: 0, dedicatedPerformance: false },
      blockers: [error instanceof Error ? error.message : String(error)],
      nextCommand: "inspect the malformed evidence before retrying",
    };
  }
  const text = `${JSON.stringify(diagnostic, null, 2)}\n`;
  if (parsed.outputPath !== null) {
    mkdirSync(dirname(parsed.outputPath), { recursive: true });
    writeFileSync(parsed.outputPath, text, { mode: 0o600 });
  }
  process.stdout.write(text);
  if (diagnostic.status !== "passed") process.exitCode = 1;
  return diagnostic;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(
      `sytui-release-evidence: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

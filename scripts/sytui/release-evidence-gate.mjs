#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validateRouteAdmission } from "./release-evidence-admission.mjs";
import {
  RELEASE_EVIDENCE_SCHEMA,
  REQUIRED_PERFORMANCE_WORKLOADS,
  ROUTE_STATUSES,
  SPEC_REVISION_PATTERN,
  requireDigest,
  requireRecord,
  requireString,
  validatePerformanceReport,
} from "./release-evidence-gate-support.mjs";
import { RELEASE_EVIDENCE_PHYSICAL_CASES } from "./release-evidence-roster.generated-data.mjs";
import { validateMandatoryRoster } from "./release-evidence-roster-validation.mjs";

export const RELEASE_EVIDENCE_OUTPUT_SCHEMA = RELEASE_EVIDENCE_SCHEMA;
export const RELEASE_EVIDENCE_WORKLOADS = REQUIRED_PERFORMANCE_WORKLOADS;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/** Resolve the checked-out commit from Git, never from caller-controlled env. */
export function resolveCurrentCommit(cwd = ROOT) {
  const result = spawnSync("git", ["rev-parse", "--verify", "HEAD^{commit}"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error !== undefined || result.status !== 0) return null;
  const commit = result.stdout.trim();
  return COMMIT_PATTERN.test(commit) ? commit : null;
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

export function validateRouteEvidenceReport(value, admission = null, currentCommit = null) {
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
  const roster = validateMandatoryRoster(report);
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
  const nativeAccessibilityClaims = roster.nativeAccessibilityClaims;
  const completePhysicalCoverage = physicalRouteClaims === RELEASE_EVIDENCE_PHYSICAL_CASES.length;
  if ((report.status === "passed" || admission !== null) && !completePhysicalCoverage) {
    throw new Error(
      admission === null
        ? "route evidence report passed without complete physical route coverage"
        : "route admission requires complete physical route coverage",
    );
  }
  if (report.status === "passed" && report.cases.some((item) => item.status !== "passed")) {
    throw new Error("route evidence report passed while a case was not passed");
  }
  if (physicalRouteClaims > 0 && (report.status !== "passed" || nativeAccessibilityClaims === 0)) {
    throw new Error("route evidence report physical claim lacks complete mandatory coverage");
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
      currentCommit,
    );
  }
  return Object.freeze({
    status: report.status,
    physicalRouteClaims,
    nativeAccessibilityClaims,
    caseCount: report.cases.length,
  });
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
  currentCommit = null,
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
        : validateRouteEvidenceReport(routeReport, routeAdmission, currentCommit);
  const performance =
    performanceEvidence === null
      ? blockedEvidence("dedicated performance", "provision the trusted dedicated host and signer")
      : requireDedicated && performanceAdmission === null
        ? blockedWithoutAdmission(
            "dedicated performance",
            "provide the trusted dedicated host receipt and release admission",
          )
        : validatePerformanceReport(performanceEvidence, performanceAdmission, currentCommit);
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
    const hasAdmission =
      parsed.routeAdmissionPath !== null || parsed.performanceAdmissionPath !== null;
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
      currentCommit: hasAdmission ? resolveCurrentCommit(ROOT) : null,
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

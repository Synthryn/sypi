import {
  RELEASE_EVIDENCE_FIXTURE_DIGEST,
  RELEASE_EVIDENCE_NODE_RUNTIMES,
  RELEASE_EVIDENCE_PHYSICAL_CASES,
  RELEASE_EVIDENCE_ROSTER_CASES,
  RELEASE_EVIDENCE_ROSTER_COVERAGE,
  RELEASE_EVIDENCE_ROSTER_DIGEST,
  RELEASE_EVIDENCE_ROSTER_VERSION,
} from "./release-evidence-roster.generated-data.mjs";
import { validateRuntimeReceiptUniqueness } from "./release-evidence-runtime.generated-data.mjs";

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

function requireExactKeys(value, fields, label) {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw new Error(`${label} has an unknown field ${key}`);
  }
  for (const field of fields) {
    if (!Object.hasOwn(value, field)) throw new Error(`${label}.${field} is required`);
  }
}

function sortedIds(value) {
  return [...value].toSorted((left, right) => left.localeCompare(right));
}

function expectedCoverageIds(name) {
  const ids = RELEASE_EVIDENCE_ROSTER_COVERAGE[name];
  if (ids === undefined) throw new Error(`release evidence roster has no coverage ${name}`);
  return ids;
}

function validateRosterCase(caseValue, index, expectedById) {
  const item = requireRecord(caseValue, `release evidence case ${index}`);
  const id = requireString(item.id, `release evidence case ${index}.id`);
  const expected = expectedById.get(id);
  if (expected === undefined) throw new Error(`release evidence roster has an extra case ${id}`);
  for (const field of ["matrix", "kind", "coverage"]) {
    if (item[field] !== expected[field]) {
      throw new Error(`release evidence case ${id} ${field} is not bound to the roster`);
    }
  }
  if (expected.matrix === "terminal") {
    for (const field of ["platform", "architecture", "route"]) {
      if (item[field] !== expected[field]) {
        throw new Error(`release evidence case ${id} ${field} is not bound to the roster`);
      }
    }
  }
  return id;
}

export function validateMandatoryRoster(report) {
  const value = requireRecord(report, "route evidence report");
  if (value.rosterVersion !== RELEASE_EVIDENCE_ROSTER_VERSION) {
    throw new Error("route evidence report roster version is unsupported");
  }
  if (value.rosterDigest !== RELEASE_EVIDENCE_ROSTER_DIGEST) {
    throw new Error("route evidence report roster digest is stale");
  }
  if (value.fixtureDigest !== RELEASE_EVIDENCE_FIXTURE_DIGEST) {
    throw new Error("route evidence report fixture digest is stale");
  }
  if (!Array.isArray(value.cases) || value.cases.length !== RELEASE_EVIDENCE_ROSTER_CASES.length) {
    throw new Error("route evidence report does not cover the exact mandatory roster");
  }
  const expectedById = new Map(RELEASE_EVIDENCE_ROSTER_CASES.map((item) => [item.id, item]));
  const ids = value.cases.map((item, index) => validateRosterCase(item, index, expectedById));
  if (new Set(ids).size !== ids.length)
    throw new Error("route evidence report repeats a roster case");
  if (sortedIds(ids).join("\n") !== sortedIds(expectedById.keys()).join("\n")) {
    throw new Error("route evidence report is missing a mandatory roster case");
  }
  const coverage = requireRecord(value.coverage, "route evidence report.coverage");
  const expectedCoverageNames = Object.keys(RELEASE_EVIDENCE_ROSTER_COVERAGE).toSorted();
  if (Object.keys(coverage).toSorted().join("\n") !== expectedCoverageNames.join("\n")) {
    throw new Error("route evidence report coverage is not the exact mandatory matrix");
  }
  for (const name of expectedCoverageNames) {
    const entry = requireRecord(coverage[name], `route evidence report.coverage.${name}`);
    requireExactKeys(
      entry,
      RELEASE_EVIDENCE_NODE_RUNTIMES.includes(name)
        ? ["status", "caseIds", "reason", "receiptDigests"]
        : ["status", "caseIds", "reason"],
      `route evidence report.coverage.${name}`,
    );
    if (!(entry.status === "enabled" || entry.status === "disabled")) {
      throw new Error(`route evidence report coverage ${name} has an unknown status`);
    }
    if (!Array.isArray(entry.caseIds)) {
      throw new Error(`route evidence report coverage ${name} has no case list`);
    }
    if (sortedIds(entry.caseIds).join("\n") !== sortedIds(expectedCoverageIds(name)).join("\n")) {
      throw new Error(`route evidence report coverage ${name} is incomplete or has extras`);
    }
    requireString(entry.reason, `route evidence report.coverage.${name}.reason`);
  }
  validateRuntimeReceiptUniqueness(coverage);
  const runtimeCoverageComplete = RELEASE_EVIDENCE_NODE_RUNTIMES.every(
    (runtime) => coverage[runtime].status === "enabled",
  );
  const claims = requireRecord(value.claims, "route evidence report.claims");
  const nativeAccessibilityClaims = value.cases.filter(
    (item) =>
      item.matrix === "accessibility" &&
      item.status === "passed" &&
      item.match === true &&
      item.observed?.status === "passed" &&
      item.observed.nativeClaim === true,
  ).length;
  if (
    !Number.isSafeInteger(claims.nativeAccessibilityClaims) ||
    claims.nativeAccessibilityClaims < 0
  ) {
    throw new Error("route evidence report native accessibility claim count is invalid");
  }
  if (claims.nativeAccessibilityClaims !== nativeAccessibilityClaims) {
    throw new Error(
      "route evidence report native accessibility claim count is not derived from observations",
    );
  }
  if (value.status === "passed") {
    if (nativeAccessibilityClaims === 0) {
      throw new Error("route evidence report passed without a native accessibility claim");
    }
    if (
      value.cases.some((item) => item.status !== "passed" || item.match !== true) ||
      expectedCoverageNames.some((name) => coverage[name].status !== "enabled") ||
      !runtimeCoverageComplete
    ) {
      throw new Error("route evidence report passed without full mandatory coverage");
    }
  }
  return Object.freeze({
    rosterVersion: RELEASE_EVIDENCE_ROSTER_VERSION,
    rosterDigest: RELEASE_EVIDENCE_ROSTER_DIGEST,
    fixtureDigest: RELEASE_EVIDENCE_FIXTURE_DIGEST,
    physicalCases: RELEASE_EVIDENCE_PHYSICAL_CASES,
    nativeAccessibilityClaims,
  });
}

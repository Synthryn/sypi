import {
  PERFORMANCE_ADMISSION_FIELDS,
  ROUTE_ADMISSION_FIELDS,
  canonicalHash,
  canonicalize,
  requireDigest,
  requireExactKeys,
  requireRecord,
  requireString,
  validateAdmissionHeader,
  validateCurrentCommit,
  validateOptionalReportCommit,
  verifyAdmissionSignature,
} from "./release-evidence-admission-shared.mjs";
import {
  RELEASE_EVIDENCE_FIXTURE_DIGEST,
  RELEASE_EVIDENCE_NODE_RUNTIMES,
  RELEASE_EVIDENCE_PHYSICAL_CASES,
  RELEASE_EVIDENCE_ROSTER_COVERAGE,
  RELEASE_EVIDENCE_ROSTER_DIGEST,
  RELEASE_EVIDENCE_ROSTER_VERSION,
} from "./release-evidence-roster.generated-data.mjs";
import { validateRuntimeReceiptAdmission } from "./release-evidence-runtime.generated-data.mjs";

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function hasReceiptBackedPhysicalClaim(caseValue, specRevision) {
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

function requireCompletePhysicalCoverage(report, physicalCases) {
  requireCondition(report.status === "passed", "route admission requires a passed route report");
  const claims = requireRecord(report.claims, "route evidence report.claims");
  requireCondition(
    claims.physicalRouteClaims === RELEASE_EVIDENCE_PHYSICAL_CASES.length,
    "route admission physical claim count is incomplete",
  );
  requireCondition(
    Array.isArray(physicalCases) && physicalCases.length === RELEASE_EVIDENCE_PHYSICAL_CASES.length,
    "route admission physical observations do not cover the exact physical roster",
  );
  const claimedIds = new Set();
  for (const [index, candidate] of physicalCases.entries()) {
    const item = requireRecord(candidate, `route admission physical case ${index}`);
    requireCondition(
      hasReceiptBackedPhysicalClaim(item, report.specRevision),
      `route admission physical case ${item.id} has no receipt-backed observation`,
    );
    requireCondition(!claimedIds.has(item.id), `route admission repeats physical case ${item.id}`);
    claimedIds.add(item.id);
  }
  for (const expected of RELEASE_EVIDENCE_PHYSICAL_CASES) {
    const item = report.cases.find((candidate) => candidate.id === expected.id);
    requireCondition(item !== undefined, `route admission is missing roster case ${expected.id}`);
    requireCondition(
      hasReceiptBackedPhysicalClaim(item, report.specRevision),
      `route admission physical case ${expected.id} has no receipt-backed observation`,
    );
    requireCondition(
      claimedIds.has(expected.id),
      `route admission physical observations are missing ${expected.id}`,
    );
  }
  for (const runtime of RELEASE_EVIDENCE_NODE_RUNTIMES) {
    const entry = requireRecord(
      report.coverage?.[runtime],
      `route evidence report.coverage.${runtime}`,
    );
    const expectedIds = RELEASE_EVIDENCE_ROSTER_COVERAGE[runtime];
    requireCondition(
      entry.status === "enabled",
      `route admission runtime coverage ${runtime} is disabled`,
    );
    requireCondition(
      Array.isArray(entry.caseIds) &&
        canonicalize([...entry.caseIds].toSorted((left, right) => left.localeCompare(right))) ===
          canonicalize([...expectedIds].toSorted((left, right) => left.localeCompare(right))),
      `route admission runtime coverage ${runtime} is incomplete`,
    );
  }
}

export function validateRouteAdmission(admission, report, physicalCases, currentCommit = null) {
  const value = validateAdmissionHeader(
    admission,
    ROUTE_ADMISSION_FIELDS,
    "P4-02",
    "physical-route",
    "route admission",
  );
  requireCondition(
    value.specRevision === report.specRevision && value.testDate === report.testDate,
    "route admission revision or observation date is stale",
  );
  requireCondition(
    value.fixtureDigest === report.fixtureDigest,
    "route admission fixture digest is stale",
  );
  requireCondition(
    value.fixtureDigest === RELEASE_EVIDENCE_FIXTURE_DIGEST,
    "route admission fixture digest is not the approved roster fixture",
  );
  requireCondition(
    value.rosterVersion === RELEASE_EVIDENCE_ROSTER_VERSION &&
      value.rosterDigest === RELEASE_EVIDENCE_ROSTER_DIGEST &&
      report.rosterVersion === RELEASE_EVIDENCE_ROSTER_VERSION &&
      report.rosterDigest === RELEASE_EVIDENCE_ROSTER_DIGEST,
    "route admission roster binding is stale",
  );
  requireCondition(
    Number.isSafeInteger(value.nativeAccessibilityClaims) &&
      value.nativeAccessibilityClaims > 0 &&
      value.nativeAccessibilityClaims === report.claims?.nativeAccessibilityClaims,
    "route admission has no complete native accessibility claim",
  );
  validateCurrentCommit(value.commit, currentCommit, "route admission");
  validateOptionalReportCommit(report, value.commit, "route evidence report");
  requireCondition(
    value.reportDigest === canonicalHash(report),
    "route admission report digest does not match the report",
  );
  requireCompletePhysicalCoverage(report, physicalCases);
  requireCondition(
    Array.isArray(value.cases) && value.cases.length === RELEASE_EVIDENCE_PHYSICAL_CASES.length,
    "route admission matrix does not cover the exact physical roster",
  );
  const admittedCases = value.cases.map((candidate, index) => {
    const item = requireRecord(candidate, `route admission cases[${index}]`);
    requireExactKeys(
      item,
      ["id", "platform", "architecture", "route", "evidenceDigest"],
      `route admission cases[${index}]`,
    );
    requireString(item.id, `route admission cases[${index}].id`);
    requireString(item.platform, `route admission cases[${index}].platform`);
    requireString(item.architecture, `route admission cases[${index}].architecture`);
    requireString(item.route, `route admission cases[${index}].route`);
    requireDigest(item.evidenceDigest, `route admission cases[${index}].evidenceDigest`);
    return item;
  });
  const expectedCases = RELEASE_EVIDENCE_PHYSICAL_CASES.map((expected) => {
    const item = report.cases.find((candidate) => candidate.id === expected.id);
    requireCondition(item !== undefined, `route admission is missing roster case ${expected.id}`);
    return {
      id: item.id,
      platform: item.platform,
      architecture: item.architecture,
      route: item.route,
      evidenceDigest: item.evidenceDigest,
    };
  });
  requireCondition(
    canonicalize(admittedCases) === canonicalize(expectedCases),
    "route admission matrix does not bind the exact physical cases",
  );
  validateRuntimeReceiptAdmission(value, report);
  verifyAdmissionSignature(value);
}

export function validatePerformanceAdmission(
  admission,
  receipt,
  environment,
  report,
  requiredWorkloads,
  currentCommit = null,
) {
  const value = validateAdmissionHeader(
    admission,
    PERFORMANCE_ADMISSION_FIELDS,
    "P4-04",
    "dedicated-performance",
    "performance admission",
  );
  requireCondition(
    value.environmentId === environment.environmentId,
    "performance admission environment binding is stale",
  );
  validateCurrentCommit(value.commit, currentCommit, "performance admission");
  validateOptionalReportCommit(receipt, value.commit, "dedicated performance evidence");
  validateOptionalReportCommit(report, value.commit, "dedicated performance report");
  requireCondition(
    value.manifestHash === receipt.manifestHash && value.artifactHash === receipt.artifactHash,
    "performance admission artifact binding is stale",
  );
  requireCondition(
    value.evidenceDigest === canonicalHash(receipt),
    "performance admission evidence digest does not match the receipt",
  );
  requireCondition(
    value.reportDigest === canonicalHash(report),
    "performance admission report digest does not match the report",
  );
  requireCondition(
    Array.isArray(value.workloads) &&
      canonicalize(
        [...value.workloads].toSorted((left, right) => String(left).localeCompare(String(right))),
      ) ===
        canonicalize([...requiredWorkloads].toSorted((left, right) => left.localeCompare(right))),
    "performance admission workload matrix is incomplete",
  );
  verifyAdmissionSignature(value);
}
export { canonicalHash };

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

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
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
  validateCurrentCommit(value.commit, currentCommit, "route admission");
  validateOptionalReportCommit(report, value.commit, "route evidence report");
  requireCondition(
    value.reportDigest === canonicalHash(report),
    "route admission report digest does not match the report",
  );
  requireCondition(
    Array.isArray(value.cases) && value.cases.length === physicalCases.length,
    "route admission matrix does not cover exactly the claimed cases",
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
  const expectedCases = physicalCases.map((item) => ({
    id: item.id,
    platform: item.platform,
    architecture: item.architecture,
    route: item.route,
    evidenceDigest: item.evidenceDigest,
  }));
  requireCondition(
    canonicalize(admittedCases) === canonicalize(expectedCases),
    "route admission matrix does not bind the exact physical cases",
  );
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

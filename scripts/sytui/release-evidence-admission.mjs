import { createHash, createPublicKey, verify } from "node:crypto";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const ADMISSION_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{64,}$/u;
const ADMISSION_ISSUER = "sytui-controlled-release-admission";
const ADMISSION_ROOT_KEY_ID = "sytui-control-plane-root-01";
const ADMISSION_ROOT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA2Vhs3a4+Ms7HupYTszIDRnqQQAl5uKj/aEUXsL1qaAo=
-----END PUBLIC KEY-----`;
const ROUTE_ADMISSION_FIELDS = Object.freeze([
  "schemaVersion",
  "ticket",
  "kind",
  "algorithm",
  "issuer",
  "keyId",
  "commit",
  "fixtureDigest",
  "specRevision",
  "testDate",
  "reportDigest",
  "cases",
  "signature",
]);
const PERFORMANCE_ADMISSION_FIELDS = Object.freeze([
  "schemaVersion",
  "ticket",
  "kind",
  "algorithm",
  "issuer",
  "keyId",
  "commit",
  "environmentId",
  "manifestHash",
  "artifactHash",
  "evidenceDigest",
  "reportDigest",
  "workloads",
  "signature",
]);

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

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function canonicalHash(value) {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

function requireExactKeys(value, fields, label) {
  const expected = new Set(fields);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) throw new Error(`${label} has an unknown field ${key}`);
  }
  for (const field of fields) {
    if (!Object.hasOwn(value, field)) throw new Error(`${label}.${field} is required`);
  }
}

function admissionPayload(admission) {
  return canonicalize(
    Object.fromEntries(
      Object.keys(admission)
        .filter((field) => field !== "signature")
        .map((field) => [field, admission[field]]),
    ),
  );
}

function verifyAdmissionSignature(admission) {
  const signature = requireString(admission.signature, "release admission.signature");
  if (!ADMISSION_SIGNATURE_PATTERN.test(signature)) {
    throw new Error("release admission signature is malformed");
  }
  let valid = false;
  try {
    valid = verify(
      null,
      Buffer.from(admissionPayload(admission)),
      createPublicKey(ADMISSION_ROOT_PUBLIC_KEY),
      Buffer.from(signature, "base64url"),
    );
  } catch (error) {
    throw new Error(
      `release admission signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!valid) throw new Error("release admission signature is invalid");
}

function validateAdmissionHeader(admission, fields, ticket, kind, label) {
  const value = requireRecord(admission, label);
  requireExactKeys(value, fields, label);
  if (
    value.schemaVersion !== 1 ||
    value.ticket !== ticket ||
    value.kind !== kind ||
    value.algorithm !== "ed25519" ||
    value.issuer !== ADMISSION_ISSUER ||
    value.keyId !== ADMISSION_ROOT_KEY_ID
  ) {
    throw new Error(`${label} schema, kind, issuer, or key is not approved`);
  }
  const commit = requireString(value.commit, `${label}.commit`);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit)) {
    throw new Error(`${label}.commit is malformed`);
  }
  return value;
}

export function validateRouteAdmission(admission, report, physicalCases) {
  const value = validateAdmissionHeader(
    admission,
    ROUTE_ADMISSION_FIELDS,
    "P4-02",
    "physical-route",
    "route admission",
  );
  if (value.specRevision !== report.specRevision || value.testDate !== report.testDate) {
    throw new Error("route admission revision or observation date is stale");
  }
  if (value.fixtureDigest !== report.fixtureDigest) {
    throw new Error("route admission fixture digest is stale");
  }
  if (value.reportDigest !== canonicalHash(report)) {
    throw new Error("route admission report digest does not match the report");
  }
  if (!Array.isArray(value.cases) || value.cases.length !== physicalCases.length) {
    throw new Error("route admission matrix does not cover exactly the claimed cases");
  }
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
  if (canonicalize(admittedCases) !== canonicalize(expectedCases)) {
    throw new Error("route admission matrix does not bind the exact physical cases");
  }
  verifyAdmissionSignature(value);
}

export function validatePerformanceAdmission(
  admission,
  receipt,
  environment,
  report,
  requiredWorkloads,
) {
  const value = validateAdmissionHeader(
    admission,
    PERFORMANCE_ADMISSION_FIELDS,
    "P4-04",
    "dedicated-performance",
    "performance admission",
  );
  if (value.environmentId !== environment.environmentId) {
    throw new Error("performance admission environment binding is stale");
  }
  if (value.manifestHash !== receipt.manifestHash || value.artifactHash !== receipt.artifactHash) {
    throw new Error("performance admission artifact binding is stale");
  }
  if (value.evidenceDigest !== canonicalHash(receipt)) {
    throw new Error("performance admission evidence digest does not match the receipt");
  }
  if (value.reportDigest !== canonicalHash(report)) {
    throw new Error("performance admission report digest does not match the report");
  }
  if (
    !Array.isArray(value.workloads) ||
    canonicalize(
      [...value.workloads].toSorted((left, right) => String(left).localeCompare(String(right))),
    ) !== canonicalize([...requiredWorkloads].toSorted((left, right) => left.localeCompare(right)))
  ) {
    throw new Error("performance admission workload matrix is incomplete");
  }
  verifyAdmissionSignature(value);
}

export { canonicalHash };

import { createHash, createPublicKey, verify } from "node:crypto";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const ADMISSION_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{64,}$/u;
const ADMISSION_ISSUER = "sytui-controlled-release-admission";
const ADMISSION_ROOT_KEY_ID = "sytui-control-plane-root-01";
const ADMISSION_ROOT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA2Vhs3a4+Ms7HupYTszIDRnqQQAl5uKj/aEUXsL1qaAo=
-----END PUBLIC KEY-----`;
export const ROUTE_ADMISSION_FIELDS = Object.freeze([
  "schemaVersion",
  "ticket",
  "kind",
  "algorithm",
  "issuer",
  "keyId",
  "commit",
  "fixtureDigest",
  "rosterVersion",
  "rosterDigest",
  "specRevision",
  "testDate",
  "nativeAccessibilityClaims",
  "reportDigest",
  ..."cases runtimeReceipts".split(" "),
  "signature",
]);
export const PERFORMANCE_ADMISSION_FIELDS = Object.freeze([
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

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireRecord(value, label) {
  requireCondition(isRecord(value), `${label} must be an object`);
  return value;
}

export function requireString(value, label) {
  requireCondition(
    typeof value === "string" && value.length > 0,
    `${label} must be a non-empty string`,
  );
  return value;
}

export function requireDigest(value, label) {
  const digest = requireString(value, label);
  requireCondition(SHA256_PATTERN.test(digest), `${label} must be a SHA-256 digest`);
  return digest;
}

export function requireCommit(value, label) {
  const commit = requireString(value, label);
  requireCondition(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit), `${label} is malformed`);
  return commit;
}

export function validateCurrentCommit(admissionCommit, currentCommit, label) {
  requireCondition(currentCommit !== null, `${label} requires a trusted current commit binding`);
  const expectedCommit = requireCommit(currentCommit, "trusted current commit");
  requireCondition(
    admissionCommit === expectedCommit,
    `${label}.commit is stale for the current checkout`,
  );
}

export function validateOptionalReportCommit(report, admissionCommit, label) {
  if (report.commit === undefined) return;
  const reportCommit = requireCommit(report.commit, `${label}.commit`);
  requireCondition(
    reportCommit === admissionCommit,
    `${label}.commit is not bound to the admission commit`,
  );
}

export function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function canonicalHash(value) {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

export function requireExactKeys(value, fields, label) {
  const expected = new Set(fields);
  for (const key of Object.keys(value)) {
    requireCondition(expected.has(key), `${label} has an unknown field ${key}`);
  }
  for (const field of fields) {
    requireCondition(Object.hasOwn(value, field), `${label}.${field} is required`);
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

export function verifyAdmissionSignature(admission) {
  const signature = requireString(admission.signature, "release admission.signature");
  requireCondition(
    ADMISSION_SIGNATURE_PATTERN.test(signature),
    "release admission signature is malformed",
  );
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
  requireCondition(valid, "release admission signature is invalid");
}

export function validateAdmissionHeader(admission, fields, ticket, kind, label) {
  const value = requireRecord(admission, label);
  requireExactKeys(value, fields, label);
  requireCondition(
    value.schemaVersion === 1 &&
      value.ticket === ticket &&
      value.kind === kind &&
      value.algorithm === "ed25519" &&
      value.issuer === ADMISSION_ISSUER &&
      value.keyId === ADMISSION_ROOT_KEY_ID,
    `${label} schema, kind, issuer, or key is not approved`,
  );
  requireCommit(value.commit, `${label}.commit`);
  return value;
}

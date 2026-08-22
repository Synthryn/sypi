import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  SYTUI_CORE_REVISION,
  type ContractResult,
  type JsonObject,
  type JsonValue,
} from "@sytui/spec";

const ADAPTER_MANIFEST_REVISION = "0.1" as const;
const ADAPTER_CONTRACT_REVISION = SYTUI_CORE_REVISION;
const ADAPTER_MANIFEST_KEYS = Object.freeze([
  "adapterId",
  "adapterRevision",
  "artifactDigest",
  "artifactVersion",
  "contractId",
  "contractRevision",
  "fixtureIds",
  "keyboardPointerParity",
  "licenseExpression",
  "lifecycleTrace",
  "manifestDigest",
  "manifestRevision",
  "packageId",
  "peerRange",
  "publicImports",
  "supportLabel",
] as const);
const MANIFEST_DIGEST_KEYS = Object.freeze(
  ADAPTER_MANIFEST_KEYS.filter((key) => key !== "manifestDigest"),
);
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const VERSION_PATTERN =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const REVISION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
export const MAX_FIXTURES = 256;
const MAX_IMPORTS = 256;
const MAX_PEER_RANGE_LENGTH = 128;

export const ADAPTER_TEST_KIT_REVISION = "0.1" as const;
export const ADAPTER_CONFORMANCE_SCHEMA_REVISION = "0.1" as const;

export type AdapterSupportLabel = "supported" | "experimental" | "unavailable" | "unsupported";

export interface AdapterManifestInput {
  readonly adapterId: string;
  readonly adapterRevision: string;
  readonly artifactDigest: string;
  readonly artifactVersion: string;
  readonly fixtureIds: readonly string[];
  readonly keyboardPointerParity: true;
  readonly licenseExpression: "MIT";
  readonly lifecycleTrace: true;
  readonly packageId: string;
  readonly peerRange: string | null;
  readonly publicImports: readonly string[];
  readonly supportLabel: AdapterSupportLabel;
}

export interface AdapterTestManifest extends AdapterManifestInput {
  readonly contractId: "sytui.core";
  readonly contractRevision: typeof ADAPTER_CONTRACT_REVISION;
  readonly manifestDigest: string;
  readonly manifestRevision: typeof ADAPTER_MANIFEST_REVISION;
}

export interface AdapterManifestValidationOptions {
  readonly expectedArtifactDigest?: string;
  readonly expectedContractRevision?: typeof ADAPTER_CONTRACT_REVISION;
}

export function createAdapterManifest(input: AdapterManifestInput): AdapterTestManifest {
  const manifestWithoutDigest = Object.freeze({
    adapterId: input.adapterId,
    adapterRevision: input.adapterRevision,
    artifactDigest: input.artifactDigest,
    artifactVersion: input.artifactVersion,
    contractId: "sytui.core" as const,
    contractRevision: ADAPTER_CONTRACT_REVISION,
    fixtureIds: Object.freeze([...input.fixtureIds]),
    keyboardPointerParity: true as const,
    licenseExpression: "MIT" as const,
    lifecycleTrace: true as const,
    manifestRevision: ADAPTER_MANIFEST_REVISION,
    packageId: input.packageId,
    peerRange: input.peerRange,
    publicImports: Object.freeze([...input.publicImports]),
    supportLabel: input.supportLabel,
  });
  const manifestDigest = sha256Text(serializeCanonicalJson(manifestWithoutDigest));
  return Object.freeze({ ...manifestWithoutDigest, manifestDigest });
}

export function validateAdapterManifest(
  value: unknown,
  options: AdapterManifestValidationOptions = {},
): ContractResult<AdapterTestManifest> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const candidate = normalized.value;
  if (!isJsonObject(candidate) || !hasExactKeys(candidate, ADAPTER_MANIFEST_KEYS)) {
    return manifestFailure(
      "a closed adapter test manifest",
      "malformed manifest fields",
      "restore every required adapter manifest field and remove unknown fields",
    );
  }
  if (
    candidate.manifestRevision !== ADAPTER_MANIFEST_REVISION ||
    candidate.contractId !== "sytui.core" ||
    candidate.contractRevision !==
      (options.expectedContractRevision ?? ADAPTER_CONTRACT_REVISION) ||
    candidate.keyboardPointerParity !== true ||
    candidate.lifecycleTrace !== true ||
    candidate.licenseExpression !== "MIT" ||
    !isSupportLabel(candidate.supportLabel) ||
    !isIdentifier(candidate.adapterId) ||
    !isRevision(candidate.adapterRevision) ||
    !isIdentifier(candidate.packageId) ||
    !isVersion(candidate.artifactVersion) ||
    !isSha256(candidate.artifactDigest) ||
    !isSha256(candidate.manifestDigest) ||
    !isPeerRange(candidate.peerRange) ||
    !isIdentifierList(candidate.fixtureIds, MAX_FIXTURES, true) ||
    !isIdentifierList(candidate.publicImports, MAX_IMPORTS, true) ||
    candidate.publicImports.some(isPrivateImport)
  ) {
    return manifestFailure(
      "a SyTUI adapter manifest with public imports, parity, and bounded identity",
      "invalid adapter manifest value",
      "repair the adapter revision, contract, digest, support label, or public import list",
    );
  }
  if (options.expectedArtifactDigest !== undefined) {
    if (!isSha256(options.expectedArtifactDigest)) {
      return manifestFailure(
        "a SHA-256 expected artifact digest",
        "invalid expected artifact digest",
        "provide the packed artifact SHA-256 digest",
      );
    }
    if (candidate.artifactDigest !== options.expectedArtifactDigest) {
      return contractFailure({
        code: "SYTUI_HASH_MISMATCH",
        class: "contract-mismatch",
        operation: "manifest.verify",
        expected: [options.expectedArtifactDigest],
        received: [candidate.artifactDigest],
        remedy: "rebuild the adapter artifact and regenerate its manifest digest",
        context: contractErrorContext({
          contractId: "sytui.core",
          contractRevision: ADAPTER_CONTRACT_REVISION,
        }),
      });
    }
  }
  const withoutDigest = omitManifestDigest(candidate);
  const computedDigest = sha256Text(serializeCanonicalJson(withoutDigest));
  if (computedDigest !== candidate.manifestDigest) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "manifest.verify",
      expected: [candidate.manifestDigest],
      received: [computedDigest],
      remedy: "regenerate manifestDigest from the exact closed manifest fields",
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: ADAPTER_CONTRACT_REVISION,
      }),
    });
  }
  return contractSuccess(
    Object.freeze({
      adapterId: candidate.adapterId,
      adapterRevision: candidate.adapterRevision,
      artifactDigest: candidate.artifactDigest,
      artifactVersion: candidate.artifactVersion,
      contractId: candidate.contractId,
      contractRevision: candidate.contractRevision,
      fixtureIds: Object.freeze([...candidate.fixtureIds]),
      keyboardPointerParity: candidate.keyboardPointerParity,
      licenseExpression: candidate.licenseExpression,
      lifecycleTrace: candidate.lifecycleTrace,
      manifestDigest: candidate.manifestDigest,
      manifestRevision: candidate.manifestRevision,
      packageId: candidate.packageId,
      peerRange: candidate.peerRange,
      publicImports: Object.freeze([...candidate.publicImports]),
      supportLabel: candidate.supportLabel,
    }),
  );
}

export const verifyAdapterManifest = validateAdapterManifest;

export interface SupportLabelEvidence {
  readonly candidate: "supported" | "experimental";
  readonly fixtureCount: number;
  readonly passedFixtureCount: number;
  readonly keyboardPointerParity: boolean;
  readonly lifecycleParity: boolean;
  readonly peerRangeMatched: boolean;
  readonly publicBoundary: boolean;
}

export interface SupportLabelDecision {
  readonly label: AdapterSupportLabel;
  readonly claim: "adapter-conformance" | "not-supported";
  readonly reasons: readonly string[];
  readonly conditions: readonly string[];
  readonly digest: string;
}

export function decideAdapterSupportLabel(evidence: SupportLabelEvidence): SupportLabelDecision {
  const reasons: string[] = [];
  const conditions: string[] = [];
  if (!isCount(evidence.fixtureCount) || !isCount(evidence.passedFixtureCount)) {
    reasons.push("fixture counts are outside the bounded support decision range");
  } else if (evidence.fixtureCount === 0) {
    reasons.push("no conformance fixtures were executed");
  } else if (evidence.passedFixtureCount !== evidence.fixtureCount) {
    reasons.push("one or more conformance fixtures failed");
  }
  if (!evidence.keyboardPointerParity)
    reasons.push("keyboard and pointer routes are not equivalent");
  if (!evidence.lifecycleParity) reasons.push("lifecycle traces are not equivalent");
  if (!evidence.publicBoundary) reasons.push("the adapter boundary contains a private import");
  if (!evidence.peerRangeMatched)
    conditions.push("the declared framework peer range must match the witness");

  let label: AdapterSupportLabel;
  if (!evidence.peerRangeMatched) label = "unavailable";
  else if (reasons.length > 0) label = "unsupported";
  else label = evidence.candidate;
  if (label === "supported" || label === "experimental") {
    conditions.push("physical terminal and native accessibility support are separate claims");
  }
  const claim: SupportLabelDecision["claim"] =
    label === "supported" || label === "experimental" ? "adapter-conformance" : "not-supported";
  const decisionValue = { label, claim, reasons, conditions };
  return Object.freeze({
    label,
    claim: decisionValue.claim,
    reasons: Object.freeze([...reasons]),
    conditions: Object.freeze([...conditions]),
    digest: sha256Text(serializeCanonicalJson(decisionValue)),
  });
}

export const supportLabel = decideAdapterSupportLabel;

function manifestFailure(
  expected: string,
  received: string,
  remedy: string,
): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_MANIFEST_MALFORMED",
    class: "invalid-input",
    operation: "manifest.verify",
    expected: [expected],
    received: [received],
    remedy,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: ADAPTER_CONTRACT_REVISION,
    }),
  });
}
function omitManifestDigest(value: JsonObject): JsonObject {
  const result: Record<string, JsonValue> = {};
  for (const key of MANIFEST_DIGEST_KEYS) {
    const field = value[key];
    if (field !== undefined) result[key] = field;
  }
  return result;
}

function orderedKeys(values: readonly string[]): readonly string[] {
  const ordered: string[] = [];
  for (const value of values) {
    let index = 0;
    while (index < ordered.length && ordered[index] < value) index += 1;
    ordered.splice(index, 0, value);
  }
  return ordered;
}

function hasExactKeys(value: JsonObject, keys: readonly string[]): boolean {
  const actual = orderedKeys(Object.keys(value));
  const expected = orderedKeys(keys);
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

function isIdentifierList(
  value: unknown,
  limit: number,
  requireNonEmpty = false,
): value is readonly string[] {
  if (!Array.isArray(value) || value.length > limit || (requireNonEmpty && value.length === 0)) {
    return false;
  }
  const entries: readonly unknown[] = value;
  return entries.every(isIdentifier);
}

function isRevision(value: unknown): value is string {
  return typeof value === "string" && REVISION_PATTERN.test(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION_PATTERN.test(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

function isPeerRange(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length <= MAX_PEER_RANGE_LENGTH);
}

function isSupportLabel(value: unknown): value is AdapterSupportLabel {
  return (
    value === "supported" ||
    value === "experimental" ||
    value === "unavailable" ||
    value === "unsupported"
  );
}

export function isPrivateImport(value: string): boolean {
  return (
    value.startsWith("#") ||
    value.includes("/src/") ||
    value.includes("/dist/") ||
    value.includes("\\")
  );
}
function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_FIXTURES;
}

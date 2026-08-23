import { createHash } from "node:crypto";

import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  safeContractValue,
  type ContractResult,
} from "./errors.ts";
import { TRUSTED_REVISION_LEDGER } from "./ledger.ts";
import { normalizeJsonValue } from "./json.ts";
import { isContractIdentifier, isExactV0Revision } from "./revision.ts";

export const SYTUI_CORE_CONTRACT_ID = "sytui.core";
export const SYTUI_CORE_REVISION = "0.6";
export const EVENTS_REVISION = "0.4";
export const ACCESSIBILITY_REVISION = "0.4";
export const SUPPORTED_SYTUI_CORE_REVISIONS = Object.freeze([SYTUI_CORE_REVISION] as const);
export const CONTRACT_IDS = Object.freeze([
  "sytui.core",
  "events",
  "CellFrame",
  "TerminalTransaction",
  "accessibility",
  "scenarios",
  "traces",
] as const);

export type ContractId = (typeof CONTRACT_IDS)[number];
export type SytuiCoreRevision = (typeof SUPPORTED_SYTUI_CORE_REVISIONS)[number];

export interface FeatureRevision {
  readonly featureId: string;
  readonly revision: string;
}

export interface ContractRevisionRecord {
  readonly contractId: ContractId;
  readonly revision: string;
  readonly semanticHash: string;
  readonly schemaHash: string;
  readonly vectorSetDigest: string;
}

export type CanonicalJsonValue =
  | null
  | boolean
  | string
  | readonly CanonicalJsonValue[]
  | Readonly<{ readonly [key: string]: CanonicalJsonValue }>;

export interface RevisionIdentityRecord {
  readonly contractId: ContractId;
  readonly identity: Readonly<{ readonly [key: string]: CanonicalJsonValue }>;
  readonly identityKind: "schema" | "semantic";
  readonly revision: string;
}

export interface SchemaHashes {
  readonly "sytui.core": string;
  readonly events: string;
  readonly CellFrame: string;
  readonly TerminalTransaction: string;
  readonly accessibility: string;
  readonly scenarios: string;
  readonly traces: string;
}

/** Digests for the checked-in fixture artifacts that exercise this contract. */
export interface ContractArtifactDigests {
  readonly canonicalValues: string;
  readonly compatibilityMatrix: string;
  readonly invalidFixtures: string;
}

export interface CompatibilityAxisPolicy {
  readonly adapter: "exact-v0";
  readonly capability: "observed-route-evidence";
  readonly feature: "required-refuses-optional-degrades";
  readonly package: "exact-semver-independent";
  readonly profile: "exact-profile-id";
  readonly spec: "exact-v0";
}

export interface ContractManifest {
  readonly contractId: typeof SYTUI_CORE_CONTRACT_ID;
  readonly revision: SytuiCoreRevision;
  readonly hashAlgorithm: "sha256";
  readonly semanticHash: string;
  readonly schemaHashes: SchemaHashes;
  readonly vectorSetDigest: string;
  readonly artifactDigests: ContractArtifactDigests;
  readonly requiredFeatures: readonly FeatureRevision[];
  readonly optionalFeatures: readonly FeatureRevision[];
  readonly revisions: readonly ContractRevisionRecord[];
  readonly compatibilityAxes: CompatibilityAxisPolicy;
  readonly manifestDigest: string;
}

interface UnknownObject {
  readonly [key: string]: unknown;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const GENERATION_PATTERN = /^(0|[1-9]\d*)$/;
const MAX_FEATURES = 64;
const MANIFEST_KEYS = Object.freeze([
  "compatibilityAxes",
  "artifactDigests",
  "contractId",
  "hashAlgorithm",
  "manifestDigest",
  "optionalFeatures",
  "requiredFeatures",
  "revision",
  "revisions",
  "schemaHashes",
  "semanticHash",
  "vectorSetDigest",
]);
const REVISION_KEYS = Object.freeze([
  "contractId",
  "revision",
  "schemaHash",
  "semanticHash",
  "vectorSetDigest",
]);
const FEATURE_KEYS = Object.freeze(["featureId", "revision"]);
const AXIS_KEYS = Object.freeze(["adapter", "capability", "feature", "package", "profile", "spec"]);
const ARTIFACT_DIGEST_KEYS = Object.freeze([
  "canonicalValues",
  "compatibilityMatrix",
  "invalidFixtures",
]);

export function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function computeRevisionDigest(record: RevisionIdentityRecord): string {
  return sha256Text(canonicalJson(record));
}

export function isSha256Digest(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

export function isCanonicalGeneration(value: unknown): value is string {
  return typeof value === "string" && GENERATION_PATTERN.test(value);
}

export function computeManifestDigest(manifest: ContractManifest): string {
  return sha256Text(canonicalJson(manifestDigestPayload(manifest)));
}

export function verifyManifest(value: unknown): ContractResult<ContractManifest> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) {
    return malformedManifest(
      "a descriptor-safe closed contract manifest",
      "malformed boundary value",
      contractErrorContext({ contractId: SYTUI_CORE_CONTRACT_ID }),
    );
  }
  const candidate = normalized.value;
  const context = manifestErrorContext(candidate);
  if (!isUnknownObject(candidate) || !hasExactKeys(candidate, MANIFEST_KEYS)) {
    return malformedManifest("contract manifest fields", safeContractValue(candidate), context);
  }
  if (
    candidate.contractId !== SYTUI_CORE_CONTRACT_ID ||
    !isSupportedSytuiCoreRevision(candidate.revision) ||
    candidate.hashAlgorithm !== "sha256" ||
    !isSha256Digest(candidate.semanticHash) ||
    !isSha256Digest(candidate.vectorSetDigest) ||
    !isSha256Digest(candidate.manifestDigest)
  ) {
    return malformedManifest(
      `${SYTUI_CORE_CONTRACT_ID} at a trusted exact revision with sha256 digests`,
      `${safeContractValue(candidate.contractId)}:${safeContractValue(candidate.revision)}`,
      context,
    );
  }

  const schemaHashes = parseSchemaHashes(candidate.schemaHashes);
  if (schemaHashes === null) {
    return malformedManifest(
      "one sha256 schema hash per contract",
      "invalid schemaHashes",
      context,
    );
  }
  const requiredFeatures = parseFeatures(candidate.requiredFeatures);
  const optionalFeatures = parseFeatures(candidate.optionalFeatures);
  if (requiredFeatures === null || optionalFeatures === null) {
    return malformedManifest("bounded exact feature revisions", "invalid feature list", context);
  }
  if (hasFeatureOverlap(requiredFeatures, optionalFeatures)) {
    return malformedManifest(
      "disjoint required and optional features",
      "duplicate feature",
      context,
    );
  }
  const artifactDigests = parseArtifactDigests(candidate.artifactDigests);
  if (artifactDigests === null) {
    return malformedManifest(
      "sha256 digests for every checked-in contract fixture",
      "invalid artifactDigests",
      context,
    );
  }
  const revisions = parseRevisionRecords(
    candidate.revisions,
    candidate.revision,
    candidate.vectorSetDigest,
  );
  if (revisions === null) {
    return malformedManifest(
      "ordered exact revision records for all contracts",
      "invalid revisions",
      context,
    );
  }
  const compatibilityAxes = parseCompatibilityAxes(candidate.compatibilityAxes);
  if (compatibilityAxes === null) {
    return malformedManifest("six independent compatibility axes", "invalid axes", context);
  }
  if (!revisionHashesAgree(revisions, schemaHashes, candidate.semanticHash)) {
    return malformedManifest(
      "top-level hashes matching revision records",
      "inconsistent hashes",
      context,
    );
  }

  const manifest = freezeManifest({
    contractId: candidate.contractId,
    revision: candidate.revision,
    hashAlgorithm: candidate.hashAlgorithm,
    semanticHash: candidate.semanticHash,
    schemaHashes,
    vectorSetDigest: candidate.vectorSetDigest,
    artifactDigests,
    requiredFeatures,
    optionalFeatures,
    revisions,
    compatibilityAxes,
    manifestDigest: candidate.manifestDigest,
  });
  const digest = computeManifestDigest(manifest);
  if (digest !== manifest.manifestDigest) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "manifest.verify",
      expected: [manifest.manifestDigest],
      received: [digest],
      remedy: "restore the immutable manifest bytes or publish a new major.minor revision",
      context,
    });
  }
  const baseline = TRUSTED_REVISION_LEDGER.entries.find(
    (entry) => entry.contractId === manifest.contractId && entry.revision === manifest.revision,
  );
  if (baseline === undefined || baseline.manifestDigest !== manifest.manifestDigest) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "manifest.verify",
      expected: [baseline?.manifestDigest ?? "trusted revision ledger entry"],
      received: [manifest.manifestDigest],
      remedy:
        "restore the accepted revision content or publish and trust a new major.minor ledger entry",
      retryability: "never",
      context,
    });
  }
  return contractSuccess(manifest);
}

function parseSchemaHashes(value: unknown): SchemaHashes | null {
  if (!isUnknownObject(value) || !hasExactKeys(value, CONTRACT_IDS)) return null;
  for (const contractId of CONTRACT_IDS) {
    if (!isSha256Digest(value[contractId])) return null;
  }
  const core = value["sytui.core"];
  const events = value.events;
  const cellFrame = value.CellFrame;
  const transaction = value.TerminalTransaction;
  const accessibility = value.accessibility;
  const scenarios = value.scenarios;
  const traces = value.traces;
  if (
    typeof core !== "string" ||
    typeof events !== "string" ||
    typeof cellFrame !== "string" ||
    typeof transaction !== "string" ||
    typeof accessibility !== "string" ||
    typeof scenarios !== "string" ||
    typeof traces !== "string"
  ) {
    return null;
  }
  return Object.freeze({
    "sytui.core": core,
    events,
    CellFrame: cellFrame,
    TerminalTransaction: transaction,
    accessibility,
    scenarios,
    traces,
  });
}

function parseArtifactDigests(value: unknown): ContractArtifactDigests | null {
  if (!isUnknownObject(value) || !hasExactKeys(value, ARTIFACT_DIGEST_KEYS)) return null;
  const canonicalValues = value.canonicalValues;
  const compatibilityMatrix = value.compatibilityMatrix;
  const invalidFixtures = value.invalidFixtures;
  if (
    !isSha256Digest(canonicalValues) ||
    !isSha256Digest(compatibilityMatrix) ||
    !isSha256Digest(invalidFixtures)
  ) {
    return null;
  }
  return Object.freeze({ canonicalValues, compatibilityMatrix, invalidFixtures });
}

function parseFeatures(value: unknown): readonly FeatureRevision[] | null {
  if (!Array.isArray(value) || value.length > MAX_FEATURES) return null;
  const features: FeatureRevision[] = [];
  for (const candidate of value) {
    if (
      !isUnknownObject(candidate) ||
      !hasExactKeys(candidate, FEATURE_KEYS) ||
      !isContractIdentifier(candidate.featureId) ||
      !isExactV0Revision(candidate.revision)
    ) {
      return null;
    }
    if (features.some((feature) => feature.featureId === candidate.featureId)) return null;
    features.push(Object.freeze({ featureId: candidate.featureId, revision: candidate.revision }));
  }
  return Object.freeze(features);
}

function parseRevisionRecords(
  value: unknown,
  coreRevision: string,
  vectorSetDigest: string,
): readonly ContractRevisionRecord[] | null {
  if (!Array.isArray(value) || value.length !== CONTRACT_IDS.length) return null;
  const revisions: ContractRevisionRecord[] = [];
  for (let index = 0; index < CONTRACT_IDS.length; index += 1) {
    const candidate: unknown = value[index];
    const expectedId = CONTRACT_IDS[index];
    if (
      expectedId === undefined ||
      !isUnknownObject(candidate) ||
      !hasExactKeys(candidate, REVISION_KEYS) ||
      candidate.contractId !== expectedId ||
      !isExactV0Revision(candidate.revision) ||
      candidate.revision !== expectedContractRevision(expectedId, coreRevision) ||
      !isSha256Digest(candidate.semanticHash) ||
      !isSha256Digest(candidate.schemaHash) ||
      candidate.vectorSetDigest !== vectorSetDigest
    ) {
      return null;
    }
    revisions.push(
      Object.freeze({
        contractId: expectedId,
        revision: candidate.revision,
        semanticHash: candidate.semanticHash,
        schemaHash: candidate.schemaHash,
        vectorSetDigest: candidate.vectorSetDigest,
      }),
    );
  }
  return Object.freeze(revisions);
}

function expectedContractRevision(contractId: ContractId, coreRevision: string): string {
  if (contractId === SYTUI_CORE_CONTRACT_ID) return coreRevision;
  if (contractId === "events") return EVENTS_REVISION;
  if (contractId === "accessibility") return ACCESSIBILITY_REVISION;
  return "0.2";
}

function parseCompatibilityAxes(value: unknown): CompatibilityAxisPolicy | null {
  if (
    !isUnknownObject(value) ||
    !hasExactKeys(value, AXIS_KEYS) ||
    value.adapter !== "exact-v0" ||
    value.capability !== "observed-route-evidence" ||
    value.feature !== "required-refuses-optional-degrades" ||
    value.package !== "exact-semver-independent" ||
    value.profile !== "exact-profile-id" ||
    value.spec !== "exact-v0"
  ) {
    return null;
  }
  return Object.freeze({
    adapter: value.adapter,
    capability: value.capability,
    feature: value.feature,
    package: value.package,
    profile: value.profile,
    spec: value.spec,
  });
}

function revisionHashesAgree(
  revisions: readonly ContractRevisionRecord[],
  schemaHashes: SchemaHashes,
  semanticHash: string,
): boolean {
  for (const revision of revisions) {
    if (revision.schemaHash !== schemaHashes[revision.contractId]) return false;
    if (revision.contractId === SYTUI_CORE_CONTRACT_ID && revision.semanticHash !== semanticHash) {
      return false;
    }
  }
  return true;
}

function hasFeatureOverlap(
  required: readonly FeatureRevision[],
  optional: readonly FeatureRevision[],
): boolean {
  return required.some((left) => optional.some((right) => left.featureId === right.featureId));
}

function freezeManifest(manifest: ContractManifest): ContractManifest {
  return Object.freeze({
    ...manifest,
    schemaHashes: Object.freeze({ ...manifest.schemaHashes }),
    artifactDigests: Object.freeze({ ...manifest.artifactDigests }),
    requiredFeatures: Object.freeze([...manifest.requiredFeatures]),
    optionalFeatures: Object.freeze([...manifest.optionalFeatures]),
    revisions: Object.freeze([...manifest.revisions]),
    compatibilityAxes: Object.freeze({ ...manifest.compatibilityAxes }),
  });
}

function manifestDigestPayload(manifest: ContractManifest): UnknownObject {
  return {
    contractId: manifest.contractId,
    revision: manifest.revision,
    hashAlgorithm: manifest.hashAlgorithm,
    semanticHash: manifest.semanticHash,
    schemaHashes: manifest.schemaHashes,
    vectorSetDigest: manifest.vectorSetDigest,
    artifactDigests: manifest.artifactDigests,
    requiredFeatures: manifest.requiredFeatures,
    optionalFeatures: manifest.optionalFeatures,
    revisions: manifest.revisions,
    compatibilityAxes: manifest.compatibilityAxes,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (isUnknownArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isUnknownObject(value)) {
    const entries = sortedKeys(value).map(
      (key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`,
    );
    return `{${entries.join(",")}}`;
  }
  throw new TypeError("manifest digest input must contain only JSON values");
}

function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function hasExactKeys(value: UnknownObject, expected: readonly string[]): boolean {
  return (
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}

function sortedKeys(value: UnknownObject): readonly string[] {
  const sorted: string[] = [];
  for (const key of Object.keys(value)) {
    let index = 0;
    while (index < sorted.length && (sorted[index] ?? "") < key) index += 1;
    sorted.splice(index, 0, key);
  }
  return sorted;
}

function malformedManifest(
  expected: string,
  received: string,
  context: ReturnType<typeof contractErrorContext>,
): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_MANIFEST_MALFORMED",
    class: "invalid-input",
    operation: "manifest.verify",
    expected: [expected],
    received: [received],
    remedy: "replace the manifest with a validated immutable contract artifact",
    context,
  });
}

function isSupportedSytuiCoreRevision(value: unknown): value is SytuiCoreRevision {
  return SUPPORTED_SYTUI_CORE_REVISIONS.some((revision) => revision === value);
}

function manifestErrorContext(value: unknown) {
  if (!isUnknownObject(value)) return contractErrorContext();
  return contractErrorContext({
    contractId: SYTUI_CORE_CONTRACT_ID,
    contractRevision: isSupportedSytuiCoreRevision(value.revision) ? value.revision : null,
  });
}

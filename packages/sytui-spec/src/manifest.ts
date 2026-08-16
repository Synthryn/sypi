import { createHash } from "node:crypto";

import {
  contractFailure,
  contractSuccess,
  safeContractValue,
  type ContractResult,
} from "./errors.ts";
import { TRUSTED_REVISION_LEDGER } from "./ledger.ts";
import { isContractIdentifier, isExactV0Revision } from "./revision.ts";

export const SYTUI_CORE_CONTRACT_ID = "sytui.core";
export const SYTUI_CORE_REVISION = "0.1";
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
  readonly revision: typeof SYTUI_CORE_REVISION;
  readonly hashAlgorithm: "sha256";
  readonly semanticHash: string;
  readonly schemaHashes: SchemaHashes;
  readonly vectorSetDigest: string;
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
  if (!isUnknownObject(value) || !hasExactKeys(value, MANIFEST_KEYS)) {
    return malformedManifest("contract manifest fields", safeContractValue(value));
  }
  if (
    value.contractId !== SYTUI_CORE_CONTRACT_ID ||
    value.revision !== SYTUI_CORE_REVISION ||
    value.hashAlgorithm !== "sha256" ||
    !isSha256Digest(value.semanticHash) ||
    !isSha256Digest(value.vectorSetDigest) ||
    !isSha256Digest(value.manifestDigest)
  ) {
    return malformedManifest(
      `${SYTUI_CORE_CONTRACT_ID}:${SYTUI_CORE_REVISION} with sha256 digests`,
      `${safeContractValue(value.contractId)}:${safeContractValue(value.revision)}`,
    );
  }

  const schemaHashes = parseSchemaHashes(value.schemaHashes);
  if (schemaHashes === null) {
    return malformedManifest("one sha256 schema hash per contract", "invalid schemaHashes");
  }
  const requiredFeatures = parseFeatures(value.requiredFeatures);
  const optionalFeatures = parseFeatures(value.optionalFeatures);
  if (requiredFeatures === null || optionalFeatures === null) {
    return malformedManifest("bounded exact feature revisions", "invalid feature list");
  }
  if (hasFeatureOverlap(requiredFeatures, optionalFeatures)) {
    return malformedManifest("disjoint required and optional features", "duplicate feature");
  }
  const revisions = parseRevisionRecords(value.revisions, value.revision, value.vectorSetDigest);
  if (revisions === null) {
    return malformedManifest("ordered revision records for all contracts", "invalid revisions");
  }
  const compatibilityAxes = parseCompatibilityAxes(value.compatibilityAxes);
  if (compatibilityAxes === null) {
    return malformedManifest("six independent compatibility axes", "invalid axes");
  }
  if (!revisionHashesAgree(revisions, schemaHashes, value.semanticHash)) {
    return malformedManifest("top-level hashes matching revision records", "inconsistent hashes");
  }

  const manifest = freezeManifest({
    contractId: value.contractId,
    revision: value.revision,
    hashAlgorithm: value.hashAlgorithm,
    semanticHash: value.semanticHash,
    schemaHashes,
    vectorSetDigest: value.vectorSetDigest,
    requiredFeatures,
    optionalFeatures,
    revisions,
    compatibilityAxes,
    manifestDigest: value.manifestDigest,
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
    const candidate = value[index];
    const expectedId = CONTRACT_IDS[index];
    if (
      expectedId === undefined ||
      !isUnknownObject(candidate) ||
      !hasExactKeys(candidate, REVISION_KEYS) ||
      candidate.contractId !== expectedId ||
      !isExactV0Revision(candidate.revision) ||
      (expectedId === SYTUI_CORE_CONTRACT_ID && candidate.revision !== coreRevision) ||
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
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isUnknownObject(value)) {
    const entries = Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  throw new TypeError("manifest digest input must contain only JSON values");
}

function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: UnknownObject, expected: readonly string[]): boolean {
  const actual = Object.keys(value).toSorted();
  const sortedExpected = expected.toSorted();
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

function malformedManifest(expected: string, received: string): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_MANIFEST_MALFORMED",
    class: "invalid-input",
    operation: "manifest.verify",
    expected: [expected],
    received: [received],
    remedy: "replace the manifest with a validated immutable contract artifact",
  });
}

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  computeManifestDigest,
  computeRevisionDigest,
  CONTRACT_IDS,
  negotiateCompatibility,
  parseRevision,
  sha256Text,
  TRUSTED_REVISION_LEDGER,
  validateContractValue,
  verifyManifest,
  type CanonicalJsonValue,
  type CompatibilityRequest,
  type CompatibilitySupport,
  type ContractId,
  type ContractManifest,
  type ContractResult,
  type FeatureRevision,
  type RevisionIdentityRecord,
} from "../src/index.ts";
import { parseJsonStrict, serializeCanonicalJson, type JsonValue } from "../src/json.ts";

const manifestUrl = new URL("../../../spec/sytui/manifest.json", import.meta.url);
const legacyManifestUrl = new URL("../../../spec/sytui/manifest-0.1.json", import.meta.url);
const previousManifestUrl = new URL("../../../spec/sytui/manifest-0.2.json", import.meta.url);
const immutableManifestUrl = new URL("../../../spec/sytui/manifest-0.3.json", import.meta.url);
const roleManifestUrl = new URL("../../../spec/sytui/manifest-0.4.json", import.meta.url);
const vectorsUrl = new URL("../../../spec/sytui/revision-vectors.json", import.meta.url);
const matrixUrl = new URL("../../../spec/sytui/compatibility-matrix.json", import.meta.url);
const invalidFixturesUrl = new URL("../../../spec/sytui/invalid-fixtures.md", import.meta.url);
const ledgerUrl = new URL("../../../spec/sytui/revision-ledger.json", import.meta.url);
const closedSchemaReportUrl = new URL(
  "../../../spec/sytui/closed-schema-report.json",
  import.meta.url,
);

const IMMUTABLE_0_2_MANIFEST_BYTES_SHA256 =
  "965e7dfdfc710674d8b508ab1161a0e5ec04737b3f0cf92b86c269b2444938da";
const IMMUTABLE_0_2_MANIFEST_DIGEST =
  "6492c7d6abcf11ed3b6d61c8276e69dd7be0d35092e6d458a1f4190737268031";
const IMMUTABLE_0_3_MANIFEST_BYTES_SHA256 =
  "766da0777c4526311c941ecca30af3e758a7596a266d6bf609d1c7a6809b4fe3";
const IMMUTABLE_0_3_MANIFEST_DIGEST =
  "54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91";
const IMMUTABLE_0_4_MANIFEST_BYTES_SHA256 =
  "596013b945e55fa3847253bbea32e1d84919074f249bfdc308a85779a884d69d";
const IMMUTABLE_0_4_MANIFEST_DIGEST =
  "87741508fa9f2e3ed4c759bafc1366e3afe6e5235ba8f262ef3c1f33c38f8781";
const IMMUTABLE_0_6_MANIFEST_DIGEST =
  "279b09fcb891039cc4c74096941242fe97f88673d81a8b4c3557982b4021bb89";
const MUTATED_0_2_MANIFEST_BYTES_SHA256 =
  "b2ce2cce587418e222947d7dcc6f6521716f98d3b0f025b79980c50cad2f9516";

interface UnknownObject {
  readonly [key: string]: unknown;
}

interface FixtureMutation {
  readonly kind: string;
  readonly value: string;
}

interface FixtureCase {
  readonly id: string;
  readonly mutation: FixtureMutation;
  readonly outcome: string;
}

interface IdentityDigestInput {
  readonly contractId: ContractId;
  readonly revision: string;
  readonly semanticHash: string;
  readonly schemaHash: string;
}

interface RevisionVectors {
  readonly cases: readonly FixtureCase[];
  readonly historicalSchemaArtifactUrl: URL;
  readonly identityDigests: readonly IdentityDigestInput[];
  readonly schemaDocumentUrls: ReadonlyMap<ContractId, URL>;
  readonly semanticArtifactUrl: URL;
}

function readJson(url: URL): JsonValue {
  const parsed = parseJsonStrict(readFileSync(url, "utf8"));
  if (!parsed.ok) throw new Error(`strict fixture parse failed: ${parsed.error.code}`);
  return parsed.value;
}

function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`expected success, received ${result.error.code}`);
  return result.value;
}

function requireDefined<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function requestOrDefault(value: unknown, manifest: ContractManifest): unknown {
  return value ?? request(manifest);
}

function findManifestRevision(
  manifest: ContractManifest,
  input: IdentityDigestInput,
): ContractManifest["revisions"][number] | undefined {
  return manifest.revisions.find(
    (record) => record.contractId === input.contractId && record.revision === input.revision,
  );
}

function requireFailureCode<Value>(result: ContractResult<Value>): string {
  if (result.ok) throw new Error("expected a typed contract failure");
  expect(result.error.expected.length).toBeGreaterThan(0);
  expect(result.error.received.length).toBeGreaterThan(0);
  expect(result.error.remedy.length).toBeGreaterThan(0);
  expect(result.error.contractId === null || result.error.contractId.length > 0).toBe(true);
  expect(Object.isFrozen(result.error)).toBe(true);
  return result.error.code;
}

function loadManifest(): ContractManifest {
  return requireSuccess(verifyManifest(readJson(manifestUrl)));
}

function support(): CompatibilitySupport {
  return {
    generation: "7",
    package: { packageId: "@sytui/spec", version: "0.0.0" },
    adapters: [{ contractId: "native-tsx", revision: "0.1" }],
    features: [
      { featureId: "complete-scene-replacement", revision: "0.1" },
      { featureId: "accessibility-bridge", revision: "0.1" },
    ],
    profiles: ["sytui-unicode-17-narrow-v1", "default:0.1"],
    capabilities: [{ capabilityId: "mouse", routeGeneration: "7", state: "observed" }],
  };
}

function request(manifest: ContractManifest): CompatibilityRequest {
  return {
    generation: "7",
    package: { packageId: "@sytui/spec", version: "0.0.0" },
    spec: {
      contractId: manifest.contractId,
      revision: manifest.revision,
      semanticHash: manifest.semanticHash,
    },
    adapters: [{ contractId: "native-tsx", revision: "0.1" }],
    requiredFeatures: [],
    optionalFeatures: [{ featureId: "accessibility-bridge", revision: "0.1" }],
    profiles: ["sytui-unicode-17-narrow-v1"],
    capabilities: ["mouse", "kitty-keyboard"],
  };
}

function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireUnknownObject(value: unknown, message: string): UnknownObject {
  if (!isUnknownObject(value)) throw new Error(message);
  return value;
}

function requireUnknownArray(value: unknown, message: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(message);
  return value;
}

function findLedgerEntry(value: JsonValue, revision: string): UnknownObject {
  const ledger = requireUnknownObject(value, "revision ledger has no object root");
  const entries = requireUnknownArray(ledger.entries, "revision ledger has no entries");
  const entry = entries.find(
    (candidate) => isUnknownObject(candidate) && candidate.revision === revision,
  );
  return requireUnknownObject(entry, `revision ledger has no ${revision} entry`);
}

function reportPreviousManifestDigest(value: JsonValue): string {
  const report = requireUnknownObject(value, "closed schema report has no object root");
  const decision = requireUnknownObject(
    report.identityDecision,
    "closed schema report has no revision decision",
  );
  if (typeof decision.previousManifestDigest !== "string") {
    throw new Error("closed schema report has no previous manifest digest");
  }
  return decision.previousManifestDigest;
}

function isContractId(value: unknown): value is ContractId {
  return typeof value === "string" && CONTRACT_IDS.some((contractId) => contractId === value);
}

function isCanonicalJsonValue(value: unknown): value is CanonicalJsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (Array.isArray(value)) return value.every(isCanonicalJsonValue);
  return isUnknownObject(value) && Object.values(value).every(isCanonicalJsonValue);
}

function loadIdentityRecords(url: URL, identityKind: "schema" | "semantic") {
  const artifact = readJson(url);
  if (
    !isUnknownObject(artifact) ||
    artifact.artifactRevision !== "0.1" ||
    artifact.canonicalization !== "RFC8785" ||
    !Array.isArray(artifact.records)
  ) {
    throw new Error(`${identityKind} identity artifact is malformed`);
  }
  const records: RevisionIdentityRecord[] = [];
  for (const value of artifact.records) {
    if (
      !isUnknownObject(value) ||
      !isContractId(value.contractId) ||
      value.identityKind !== identityKind ||
      typeof value.revision !== "string" ||
      !isUnknownObject(value.identity) ||
      !isCanonicalJsonValue(value.identity)
    ) {
      throw new Error(`${identityKind} identity record is malformed`);
    }
    records.push({
      contractId: value.contractId,
      identity: value.identity,
      identityKind,
      revision: value.revision,
    });
  }
  return Object.freeze(records);
}

function loadFixtureCases(value: unknown, outcomeKey: "expected" | "outcome") {
  if (!isUnknownObject(value) || !Array.isArray(value.cases)) {
    throw new Error("fixture cases are missing");
  }
  const cases: FixtureCase[] = [];
  for (const candidate of value.cases) {
    if (
      !isUnknownObject(candidate) ||
      typeof candidate.id !== "string" ||
      !isUnknownObject(candidate.mutation) ||
      typeof candidate.mutation.kind !== "string" ||
      typeof candidate.mutation.value !== "string" ||
      typeof candidate[outcomeKey] !== "string"
    ) {
      throw new Error("fixture case is malformed");
    }
    cases.push({
      id: candidate.id,
      mutation: { kind: candidate.mutation.kind, value: candidate.mutation.value },
      outcome: candidate[outcomeKey],
    });
  }
  if (new Set(cases.map((candidate) => candidate.id)).size !== cases.length) {
    throw new Error("fixture case IDs must be unique");
  }
  return Object.freeze(cases);
}

function loadRevisionVectors(): RevisionVectors {
  const vectors = readJson(vectorsUrl);
  if (
    !isUnknownObject(vectors) ||
    !Array.isArray(vectors.identityDigests) ||
    !isUnknownObject(vectors.identityArtifacts) ||
    !isUnknownObject(vectors.schemaDocuments) ||
    typeof vectors.identityArtifacts.semantic !== "string" ||
    typeof vectors.historicalSchemaIdentityArtifact !== "string" ||
    !/^[a-z-]+\.json$/u.test(vectors.historicalSchemaIdentityArtifact) ||
    !/^[a-z-]+\.json$/u.test(vectors.identityArtifacts.semantic)
  ) {
    throw new Error("revision vectors are malformed");
  }
  const identityDigests: IdentityDigestInput[] = [];
  const schemaDocumentUrls = new Map<ContractId, URL>();
  for (const contractId of CONTRACT_IDS) {
    const path = vectors.schemaDocuments[contractId];
    if (typeof path !== "string" || !/^schemas\/[a-z.-]+\.json$/u.test(path)) {
      throw new Error(`revision vector schema path is malformed for ${contractId}`);
    }
    schemaDocumentUrls.set(contractId, new URL(path, vectorsUrl));
  }
  for (const value of vectors.identityDigests) {
    if (
      !isUnknownObject(value) ||
      !isContractId(value.contractId) ||
      typeof value.revision !== "string" ||
      typeof value.semanticHash !== "string" ||
      typeof value.schemaHash !== "string"
    ) {
      throw new Error("revision vector identity digest is malformed");
    }
    identityDigests.push({
      contractId: value.contractId,
      revision: value.revision,
      semanticHash: value.semanticHash,
      schemaHash: value.schemaHash,
    });
  }
  return {
    cases: loadFixtureCases(vectors, "expected"),
    historicalSchemaArtifactUrl: new URL(vectors.historicalSchemaIdentityArtifact, vectorsUrl),
    identityDigests: Object.freeze(identityDigests),
    schemaDocumentUrls,
    semanticArtifactUrl: new URL(vectors.identityArtifacts.semantic, vectorsUrl),
  };
}

function parseFeature(value: string): FeatureRevision {
  const parts = value.split(":");
  const featureId = parts[0];
  const revision = parts[1];
  if (parts.length !== 2 || featureId === undefined || revision === undefined) {
    throw new Error(`invalid feature fixture ${value}`);
  }
  return { featureId, revision };
}

function resultOutcome<Value>(result: ContractResult<Value>): string {
  return result.ok ? "accepted" : result.error.code;
}

function unavailableOptionalOutcome(
  result: ContractResult<ReturnType<typeof requireNegotiated>>,
  feature: FeatureRevision,
): string {
  if (!result.ok) return result.error.code;
  const selected = result.value.features.optional.some(
    (candidate) =>
      candidate.featureId === feature.featureId && candidate.revision === feature.revision,
  );
  const unavailable = result.value.features.unavailableOptional.some(
    (candidate) =>
      candidate.featureId === feature.featureId && candidate.revision === feature.revision,
  );
  return !selected && unavailable
    ? "accepted-unavailable-optional"
    : "accepted-invalid-optional-result";
}

function requireNegotiated(manifest: ContractManifest) {
  return requireSuccess(negotiateCompatibility(manifest, support(), request(manifest)));
}

function runFixtureCase(manifest: ContractManifest, fixture: FixtureCase): string {
  const baseSupport = support();
  const baseRequest = request(manifest);
  const { kind, value } = fixture.mutation;
  switch (kind) {
    case "none":
      return resultOutcome(negotiateCompatibility(manifest, baseSupport, baseRequest));
    case "spec-revision":
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          spec: { ...baseRequest.spec, revision: value },
        }),
      );
    case "remove-manifest-field": {
      if (value !== "revision") throw new Error(`unsupported manifest field fixture ${value}`);
      const { revision: omittedRevision, ...malformed } = manifest;
      if (omittedRevision !== "0.7") throw new Error("fixture removed an unexpected revision");
      return resultOutcome(verifyManifest(malformed));
    }
    case "semantic-hash":
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          spec: { ...baseRequest.spec, semanticHash: value },
        }),
      );
    case "trusted-baseline-content": {
      if (value !== "optional-feature") throw new Error(`unsupported baseline fixture ${value}`);
      const changed: ContractManifest = {
        ...manifest,
        optionalFeatures: [
          ...manifest.optionalFeatures,
          { featureId: "native-accessibility-host", revision: "0.1" },
        ],
      };
      const selfConsistent: ContractManifest = {
        ...changed,
        manifestDigest: computeManifestDigest(changed),
      };
      if (computeManifestDigest(selfConsistent) !== selfConsistent.manifestDigest) {
        throw new Error("mutated fixture must remain self-consistent");
      }
      return resultOutcome(verifyManifest(selfConsistent));
    }
    case "required-feature": {
      const feature = parseFeature(value);
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          requiredFeatures: [feature],
          optionalFeatures: baseRequest.optionalFeatures.filter(
            (candidate) => candidate.featureId !== feature.featureId,
          ),
        }),
      );
    }
    case "optional-feature": {
      const feature = parseFeature(value);
      const result = negotiateCompatibility(manifest, baseSupport, {
        ...baseRequest,
        optionalFeatures: [feature],
      });
      return unavailableOptionalOutcome(result, feature);
    }
    case "generation":
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, { ...baseRequest, generation: value }),
      );
    case "package-and-spec-revision": {
      const parts = value.split("/");
      const packageVersion = parts[0];
      const specRevision = parts[1];
      if (parts.length !== 2 || packageVersion === undefined || specRevision === undefined) {
        throw new Error(`invalid package/spec fixture ${value}`);
      }
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          package: { ...baseRequest.package, version: packageVersion },
          spec: { ...baseRequest.spec, revision: specRevision },
        }),
      );
    }
    case "package-version":
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          package: { ...baseRequest.package, version: value },
        }),
      );
    case "adapter-revision":
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          adapters: [{ contractId: "native-tsx", revision: value }],
        }),
      );
    case "required-feature-unavailable": {
      const unavailable = parseFeature(value);
      return resultOutcome(
        negotiateCompatibility(
          manifest,
          {
            ...baseSupport,
            features: baseSupport.features.filter(
              (feature) => feature.featureId !== unavailable.featureId,
            ),
          },
          baseRequest,
        ),
      );
    }
    case "optional-feature-unavailable": {
      const unavailable = parseFeature(value);
      const result = negotiateCompatibility(
        manifest,
        {
          ...baseSupport,
          features: baseSupport.features.filter(
            (feature) => feature.featureId !== unavailable.featureId,
          ),
        },
        { ...baseRequest, optionalFeatures: [unavailable] },
      );
      return unavailableOptionalOutcome(result, unavailable);
    }
    case "profile":
      return resultOutcome(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          profiles: [value],
        }),
      );
    case "capability-not-reported": {
      const result = requireSuccess(
        negotiateCompatibility(manifest, baseSupport, {
          ...baseRequest,
          capabilities: [value],
        }),
      );
      const evidence = result.capabilities[0];
      return result.capabilities.length === 1 &&
        evidence?.capabilityId === value &&
        evidence.routeGeneration === baseSupport.generation &&
        evidence.state === "unknown" &&
        evidence.reason === "not-reported"
        ? "accepted-unknown-capability"
        : "accepted-invalid-capability-evidence";
    }
    case "capability-stale-observation": {
      const result = requireSuccess(
        negotiateCompatibility(
          manifest,
          {
            ...baseSupport,
            capabilities: [{ capabilityId: value, routeGeneration: "4", state: "observed" }],
          },
          { ...baseRequest, capabilities: [value] },
        ),
      );
      const evidence = result.capabilities[0];
      return result.capabilities.length === 1 &&
        evidence?.capabilityId === value &&
        evidence.routeGeneration === "4" &&
        evidence.state === "unknown" &&
        evidence.reason === "stale-route-generation"
        ? "accepted-unknown-stale-capability"
        : "accepted-invalid-capability-evidence";
    }
    default:
      throw new Error(`unimplemented fixture mutation ${kind}`);
  }
}

const revisionVectors = loadRevisionVectors();
const matrixCases = loadFixtureCases(readJson(matrixUrl), "outcome");

describe("SyTUI contract manifest", () => {
  it("reproduces canonical identity, manifest, vector, and ledger digests", () => {
    const manifest = loadManifest();
    const semanticRecords = loadIdentityRecords(revisionVectors.semanticArtifactUrl, "semantic");

    expect(computeManifestDigest(manifest)).toBe(manifest.manifestDigest);
    expect(sha256Text(readFileSync(vectorsUrl, "utf8"))).toBe(manifest.vectorSetDigest);
    expect(sha256Text(readFileSync(matrixUrl, "utf8"))).toBe(
      manifest.artifactDigests.compatibilityMatrix,
    );
    expect(sha256Text(readFileSync(invalidFixturesUrl, "utf8"))).toBe(
      manifest.artifactDigests.invalidFixtures,
    );
    expect(readJson(ledgerUrl)).toEqual(TRUSTED_REVISION_LEDGER);
    expect(Object.isFrozen(TRUSTED_REVISION_LEDGER.entries)).toBe(true);
    expect(TRUSTED_REVISION_LEDGER.entries.every(Object.isFrozen)).toBe(true);
    expect(revisionVectors.identityDigests).toHaveLength(CONTRACT_IDS.length);

    for (const input of revisionVectors.identityDigests) {
      const semanticRecord = semanticRecords.find(
        (record) => record.contractId === input.contractId,
      );
      const manifestRecord = findManifestRevision(manifest, input);
      const requiredSemanticRecord = requireDefined(
        semanticRecord,
        `missing ${input.contractId} semantic identity`,
      );
      const requiredManifestRecord = requireDefined(
        manifestRecord,
        `missing ${input.contractId} manifest revision`,
      );
      const schemaUrl = requireDefined(
        revisionVectors.schemaDocumentUrls.get(input.contractId),
        `missing ${input.contractId} schema document`,
      );
      expect(sha256Text(serializeCanonicalJson(readJson(schemaUrl)))).toBe(input.schemaHash);
      expect(computeRevisionDigest(requiredSemanticRecord)).toBe(input.semanticHash);
      expect(requiredManifestRecord.schemaHash).toBe(input.schemaHash);
      expect(requiredManifestRecord.semanticHash).toBe(input.semanticHash);
      expect(manifest.schemaHashes[input.contractId]).toBe(input.schemaHash);
    }
  });

  it("records keyboard and pointer routing policy in accepted identities", () => {
    const semanticRecords = loadIdentityRecords(revisionVectors.semanticArtifactUrl, "semantic");
    const core = semanticRecords.find((record) => record.contractId === "sytui.core");
    const events = readJson(
      requireDefined(
        revisionVectors.schemaDocumentUrls.get("events"),
        "missing events schema document",
      ),
    );

    expect(JSON.stringify(core?.identity)).toContain(
      "keyboard-pointer-or-pointer-only-command-routing",
    );
    expect(JSON.stringify(events)).toContain("keyboard");
    expect(JSON.stringify(events)).toContain("pointer");
    expect(JSON.stringify(events)).toContain("action");
  });

  it("refuses a self-consistent manifest after any fixture digest tamper", () => {
    const manifest = loadManifest();
    for (const key of ["canonicalValues", "compatibilityMatrix", "invalidFixtures"] as const) {
      const tampered = {
        ...manifest,
        artifactDigests: { ...manifest.artifactDigests, [key]: "f".repeat(64) },
      };
      const selfConsistent = {
        ...tampered,
        manifestDigest: computeManifestDigest(tampered),
      };
      expect(requireFailureCode(verifyManifest(selfConsistent))).toBe("SYTUI_HASH_MISMATCH");
    }
  });

  it("pins the immutable 0.2 manifest bytes and recorded identities", () => {
    const previousBytes = readFileSync(previousManifestUrl, "utf8");
    const previousValue = readJson(previousManifestUrl);

    expect(sha256Text(previousBytes)).toBe(IMMUTABLE_0_2_MANIFEST_BYTES_SHA256);
    expect(previousValue).toMatchObject({
      contractId: "sytui.core",
      revision: "0.2",
      semanticHash: "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26",
      schemaHashes: {
        "sytui.core": "afe5ef8870fdb74ef35aabda8429fad8d0937b444c8256f63a1a6175e46dc585",
      },
      vectorSetDigest: "7039b54040c95db1117ff149e26b2793812e147df533f6a65333a97ea74095b7",
      manifestDigest: IMMUTABLE_0_2_MANIFEST_DIGEST,
      artifactDigests: {
        canonicalValues: "5934593313a5324be1505a1e267584f6880561fe49b0d9df7adcd46de03cbefc",
        compatibilityMatrix: "3b05866d8af1ff924f2def8e8a6ff4baba30b876114035257804b282d1e2b6f1",
        invalidFixtures: "e19ba8bcd3cdd5064756d66da874f364294775e1a84282bde981d4bb91350897",
      },
    });
  });

  it("binds immutable 0.2, 0.3, and 0.4 bytes to the ledger and revision report", () => {
    const previousBytes = readFileSync(previousManifestUrl);
    const byteDigest = createHash("sha256").update(previousBytes).digest("hex");
    expect(byteDigest).toBe(IMMUTABLE_0_2_MANIFEST_BYTES_SHA256);
    expect(byteDigest).not.toBe(MUTATED_0_2_MANIFEST_BYTES_SHA256);

    const previousEntry = findLedgerEntry(readJson(ledgerUrl), "0.2");
    expect(previousEntry.manifestDigest).toBe(IMMUTABLE_0_2_MANIFEST_DIGEST);
    const immutableBytes = readFileSync(immutableManifestUrl);
    const immutableDigest = createHash("sha256").update(immutableBytes).digest("hex");
    expect(immutableDigest).toBe(IMMUTABLE_0_3_MANIFEST_BYTES_SHA256);
    expect(immutableDigest).not.toBe(MUTATED_0_2_MANIFEST_BYTES_SHA256);
    const immutableEntry = findLedgerEntry(readJson(ledgerUrl), "0.3");
    expect(immutableEntry.manifestDigest).toBe(IMMUTABLE_0_3_MANIFEST_DIGEST);
    const roleBytes = readFileSync(roleManifestUrl);
    const roleDigest = createHash("sha256").update(roleBytes).digest("hex");
    expect(roleDigest).toBe(IMMUTABLE_0_4_MANIFEST_BYTES_SHA256);
    const roleEntry = findLedgerEntry(readJson(ledgerUrl), "0.4");
    expect(roleEntry.manifestDigest).toBe(IMMUTABLE_0_4_MANIFEST_DIGEST);
    expect(reportPreviousManifestDigest(readJson(closedSchemaReportUrl))).toBe(
      IMMUTABLE_0_6_MANIFEST_DIGEST,
    );
  });

  it("preserves and refuses historical 0.1 through immutable 0.4 manifests", () => {
    const legacyValue = readJson(legacyManifestUrl);
    const legacy = verifyManifest(legacyValue);
    expect(requireFailureCode(legacy)).toBe("SYTUI_MANIFEST_MALFORMED");
    expect(requireFailureCode(validateContractValue("ContractManifest", legacyValue))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
    const previousValue = readJson(previousManifestUrl);
    expect(isUnknownObject(previousValue)).toBe(true);
    expect(previousValue).toMatchObject({
      contractId: "sytui.core",
      revision: "0.2",
      manifestDigest: IMMUTABLE_0_2_MANIFEST_DIGEST,
    });
    expect(requireFailureCode(verifyManifest(previousValue))).toBe("SYTUI_MANIFEST_MALFORMED");
    expect(requireFailureCode(validateContractValue("ContractManifest", previousValue))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
    const immutableValue = readJson(immutableManifestUrl);
    expect(isUnknownObject(immutableValue)).toBe(true);
    expect(immutableValue).toMatchObject({
      contractId: "sytui.core",
      revision: "0.3",
      manifestDigest: IMMUTABLE_0_3_MANIFEST_DIGEST,
    });
    expect(requireFailureCode(verifyManifest(immutableValue))).toBe("SYTUI_MANIFEST_MALFORMED");
    expect(requireFailureCode(validateContractValue("ContractManifest", immutableValue))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
    const roleValue = readJson(roleManifestUrl);
    expect(isUnknownObject(roleValue)).toBe(true);
    expect(roleValue).toMatchObject({
      contractId: "sytui.core",
      revision: "0.4",
      manifestDigest: IMMUTABLE_0_4_MANIFEST_DIGEST,
    });
    expect(requireFailureCode(verifyManifest(roleValue))).toBe("SYTUI_MANIFEST_MALFORMED");
    expect(requireFailureCode(validateContractValue("ContractManifest", roleValue))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
    const historicalSchemas = loadIdentityRecords(
      revisionVectors.historicalSchemaArtifactUrl,
      "schema",
    );
    expect(historicalSchemas.every((record) => record.revision === "0.1")).toBe(true);
    for (const record of historicalSchemas) {
      expect(computeRevisionDigest(record)).toMatch(/^[0-9a-f]{64}$/u);
    }
    expect(loadManifest().revision).toBe("0.7");
    const coreEntry = TRUSTED_REVISION_LEDGER.entries.find(
      (entry) => entry.contractId === "sytui.core",
    );
    expect(coreEntry?.revision).toBe("0.1");
    expect(coreEntry?.manifestDigest).toBe(
      "504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055",
    );
    const immutableEntry = TRUSTED_REVISION_LEDGER.entries.find(
      (entry) => entry.revision === "0.2",
    );
    expect(immutableEntry?.manifestDigest).toBe(IMMUTABLE_0_2_MANIFEST_DIGEST);
    const currentEntry = TRUSTED_REVISION_LEDGER.entries.find((entry) => entry.revision === "0.7");
    expect(currentEntry?.manifestDigest).toBe(
      "32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0",
    );
  });

  it.each(revisionVectors.cases)("executes revision vector $id", (fixture) => {
    const actual = runFixtureCase(loadManifest(), fixture);
    expect({ id: fixture.id, outcome: actual }).toEqual({
      id: fixture.id,
      outcome: fixture.outcome,
    });
  });

  it("accepts only immutable major.minor revision syntax", () => {
    expect(parseRevision("0.1").ok).toBe(true);
    for (const value of ["latest", "^0.1", "0.1.0", "01.1", "0.01"]) {
      expect(requireFailureCode(parseRevision(value))).toBe("SYTUI_REVISION_MALFORMED");
    }
  });
});

describe("SyTUI compatibility negotiation", () => {
  it.each(matrixCases)("executes compatibility matrix $id", (fixture) => {
    const actual = runFixtureCase(loadManifest(), fixture);
    expect({ id: fixture.id, outcome: actual }).toEqual({
      id: fixture.id,
      outcome: fixture.outcome,
    });
  });

  it("keeps package, spec, adapter, feature, profile, and capability axes separate", () => {
    const manifest = loadManifest();
    const result = requireNegotiated(manifest);

    expect(result.spec).toEqual({
      contractId: "sytui.core",
      revision: "0.7",
      semanticHash: manifest.semanticHash,
    });
    expect(result.package).toEqual({ packageId: "@sytui/spec", version: "0.0.0" });
    expect(result.adapters).toEqual([{ contractId: "native-tsx", revision: "0.1" }]);
    expect(result.features.required).toEqual([
      { featureId: "complete-scene-replacement", revision: "0.1" },
    ]);
    expect(result.profiles).toEqual(["sytui-unicode-17-narrow-v1"]);
    expect(result.capabilities).toEqual([
      { capabilityId: "mouse", routeGeneration: "7", state: "observed" },
      {
        capabilityId: "kitty-keyboard",
        routeGeneration: "7",
        state: "unknown",
        reason: "not-reported",
      },
    ]);
  });

  it.each([
    { name: "missing support fields", supportValue: {}, requestValue: undefined },
    {
      name: "non-array request axis",
      supportValue: support(),
      requestValue: { ...request(loadManifest()), adapters: null },
    },
    {
      name: "partial capability evidence",
      supportValue: {
        ...support(),
        capabilities: [{ capabilityId: "mouse", state: "observed" }],
      },
      requestValue: request(loadManifest()),
    },
    {
      name: "oversized profile identifier",
      supportValue: support(),
      requestValue: { ...request(loadManifest()), profiles: ["p".repeat(129)] },
    },
    {
      name: "malformed feature record",
      supportValue: support(),
      requestValue: {
        ...request(loadManifest()),
        requiredFeatures: [{ featureId: 7, revision: "0.1" }],
      },
    },
  ])("returns a typed failure for $name", ({ supportValue, requestValue }) => {
    const manifest = loadManifest();
    const result = negotiateCompatibility(
      manifest,
      supportValue,
      requestOrDefault(requestValue, manifest),
    );
    expect(requireFailureCode(result)).toBe("SYTUI_NEGOTIATION_MALFORMED");
  });

  it("rejects inherited entries in sparse compatibility arrays", () => {
    const manifest = loadManifest();
    const inheritedAdapters: unknown[] = [];
    inheritedAdapters.length = 1;
    const inheritedPrototype: { [key: string]: unknown } = {};
    Object.setPrototypeOf(inheritedPrototype, Array.prototype);
    Object.defineProperty(inheritedPrototype, "0", {
      enumerable: true,
      value: { contractId: "native-tsx", revision: "0.1" },
    });
    Object.setPrototypeOf(inheritedAdapters, inheritedPrototype);

    const result = negotiateCompatibility(
      manifest,
      { ...support(), adapters: inheritedAdapters },
      request(manifest),
    );
    expect(requireFailureCode(result)).toBe("SYTUI_NEGOTIATION_MALFORMED");
  });

  it("redacts secret-like values from expected and received diagnostics", () => {
    const manifest = loadManifest();
    const baseRequest = request(manifest);
    const receivedSecret = negotiateCompatibility(manifest, support(), {
      ...baseRequest,
      spec: { ...baseRequest.spec, contractId: "sk-secret" },
    });
    const expectedSecret = negotiateCompatibility(
      manifest,
      { ...support(), profiles: ["sk-secret"] },
      { ...baseRequest, profiles: ["missing-profile"] },
    );

    expect(requireFailureCode(receivedSecret)).toBe("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
    expect(requireFailureCode(expectedSecret)).toBe("SYTUI_PROFILE_UNSUPPORTED");
    expect(JSON.stringify(receivedSecret)).not.toContain("sk-secret");
    expect(JSON.stringify(expectedSecret)).not.toContain("sk-secret");
    expect(JSON.stringify(receivedSecret)).toContain("<redacted>");
    expect(JSON.stringify(expectedSecret)).toContain("<redacted>");
  });

  it("verifies caller manifests before using their features or digest", () => {
    const manifest = loadManifest();
    const forged = {
      ...manifest,
      requiredFeatures: [
        ...manifest.requiredFeatures,
        { featureId: "forged-critical", revision: "0.1" },
      ],
    };
    const selfConsistentForge = {
      ...forged,
      manifestDigest: computeManifestDigest(forged),
    };

    expect(
      requireFailureCode(negotiateCompatibility(selfConsistentForge, support(), request(manifest))),
    ).toBe("SYTUI_HASH_MISMATCH");
  });

  it("rejects a historical caller manifest before negotiation", () => {
    const manifest = loadManifest();
    const result = negotiateCompatibility(
      readJson(legacyManifestUrl),
      support(),
      request(manifest),
    );

    expect(requireFailureCode(result)).toBe("SYTUI_MANIFEST_MALFORMED");
  });

  it("refuses a 0.1 request against the concrete 0.2 schemas", () => {
    const manifest = loadManifest();
    const baseRequest = request(manifest);
    const result = negotiateCompatibility(manifest, support(), {
      ...baseRequest,
      spec: { ...baseRequest.spec, revision: "0.1" },
    });

    expect(requireFailureCode(result)).toBe("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  });
});

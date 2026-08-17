import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  canonicalizeContractJson,
  canonicalizeContractValue,
  computeManifestDigest,
  contractErrorContext,
  redactedCauseMetadata,
  SCHEMA_DOCUMENTS,
  SCHEMA_ENTRYPOINTS,
  sha256Text,
  verifyManifest,
  type ContractManifest,
  type ContractResult,
  type ContractSchemaId,
} from "../src/index.ts";
import { contractFailure } from "../src/errors.ts";
import { normalizeJsonValue, parseJsonStrict, serializeCanonicalJson } from "../src/json.ts";
import { validateContractValue } from "../src/validation.ts";

const artifactRoot = new URL("../../../spec/sytui/", import.meta.url);
const vectorsUrl = new URL("canonical-values.json", artifactRoot);
const reportUrl = new URL("closed-schema-report.json", artifactRoot);
const manifestUrl = new URL("manifest.json", artifactRoot);

interface UnknownObject {
  readonly [key: string]: unknown;
}

interface ValidVector {
  readonly id: string;
  readonly schemaId: ContractSchemaId;
  readonly value: unknown;
  readonly canonicalJson: string;
  readonly sha256: string;
}

type InvalidVector =
  | Readonly<{
      readonly id: string;
      readonly schemaId: ContractSchemaId;
      readonly kind: "json-text";
      readonly jsonText: string;
      readonly expectedCode: string;
    }>
  | Readonly<{
      readonly id: string;
      readonly schemaId: ContractSchemaId;
      readonly kind: "runtime-cycle";
      readonly expectedCode: string;
    }>
  | Readonly<{
      readonly id: string;
      readonly schemaId: ContractSchemaId;
      readonly kind: "value";
      readonly value: unknown;
      readonly expectedCode: string;
    }>;

interface ContractVectors {
  readonly schemaCatalogDigest: string;
  readonly cases: readonly ValidVector[];
  readonly invalidCases: readonly InvalidVector[];
}

interface SchemaReportRecord {
  readonly contractId: keyof typeof SCHEMA_DOCUMENTS;
  readonly path: string;
  readonly canonicalSha256: string;
  readonly closedObjectSchemas: number;
  readonly entrypoints: readonly string[];
}

interface SchemaReport {
  readonly catalogDigest: string;
  readonly contractRevision: string;
  readonly manifestDigest: string;
  readonly identityDecision: Readonly<{
    readonly kind: string;
    readonly from: string;
    readonly to: string;
    readonly previousManifestDigest: string;
    readonly reason: string;
  }>;
  readonly documents: readonly SchemaReportRecord[];
}

function readJson(url: URL): unknown {
  const parsed = parseJsonStrict(readFileSync(url, "utf8"));
  if (!parsed.ok) throw new Error(`strict fixture parse failed: ${parsed.error.code}`);
  return parsed.value;
}

function isUnknownObject(value: unknown): value is UnknownObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSchemaId(value: unknown): value is ContractSchemaId {
  return typeof value === "string" && Object.hasOwn(SCHEMA_ENTRYPOINTS, value);
}

function loadVectors(): ContractVectors {
  const artifact = readJson(vectorsUrl);
  if (
    !isUnknownObject(artifact) ||
    artifact.fixtureRevision !== "0.2" ||
    artifact.contractRevision !== "sytui.core:0.2" ||
    artifact.canonicalization !== "RFC8785-after-closed-schema-validation" ||
    typeof artifact.schemaCatalogDigest !== "string" ||
    !Array.isArray(artifact.cases) ||
    !Array.isArray(artifact.invalidCases)
  ) {
    throw new Error("canonical contract vectors are malformed");
  }
  const cases: ValidVector[] = [];
  for (const candidate of artifact.cases) {
    if (
      !isUnknownObject(candidate) ||
      typeof candidate.id !== "string" ||
      !isSchemaId(candidate.schemaId) ||
      typeof candidate.canonicalJson !== "string" ||
      typeof candidate.sha256 !== "string" ||
      !("value" in candidate)
    ) {
      throw new Error("canonical contract vector is malformed");
    }
    cases.push({
      id: candidate.id,
      schemaId: candidate.schemaId,
      value: candidate.value,
      canonicalJson: candidate.canonicalJson,
      sha256: candidate.sha256,
    });
  }
  const invalidCases: InvalidVector[] = [];
  for (const candidate of artifact.invalidCases) {
    if (
      !isUnknownObject(candidate) ||
      typeof candidate.id !== "string" ||
      !isSchemaId(candidate.schemaId) ||
      typeof candidate.expectedCode !== "string" ||
      typeof candidate.kind !== "string"
    ) {
      throw new Error("invalid contract vector is malformed");
    }
    if (candidate.kind === "json-text" && typeof candidate.jsonText === "string") {
      invalidCases.push({
        id: candidate.id,
        schemaId: candidate.schemaId,
        kind: candidate.kind,
        jsonText: candidate.jsonText,
        expectedCode: candidate.expectedCode,
      });
    } else if (candidate.kind === "value" && "value" in candidate) {
      invalidCases.push({
        id: candidate.id,
        schemaId: candidate.schemaId,
        kind: candidate.kind,
        value: candidate.value,
        expectedCode: candidate.expectedCode,
      });
    } else if (candidate.kind === "runtime-cycle") {
      invalidCases.push({
        id: candidate.id,
        schemaId: candidate.schemaId,
        kind: candidate.kind,
        expectedCode: candidate.expectedCode,
      });
    } else {
      throw new Error("invalid contract vector input is malformed");
    }
  }
  return {
    schemaCatalogDigest: artifact.schemaCatalogDigest,
    cases: Object.freeze(cases),
    invalidCases: Object.freeze(invalidCases),
  };
}

function isDocumentId(value: unknown): value is keyof typeof SCHEMA_DOCUMENTS {
  return typeof value === "string" && Object.hasOwn(SCHEMA_DOCUMENTS, value);
}

function loadSchemaReport(): SchemaReport {
  const report = readJson(reportUrl);
  if (
    !isUnknownObject(report) ||
    report.reportRevision !== "0.2" ||
    report.contractRevision !== "sytui.core:0.2" ||
    report.schemaDialect !== "https://json-schema.org/draft/2020-12/schema" ||
    report.closure !== "additionalProperties-false-on-every-object-schema" ||
    typeof report.catalogDigest !== "string" ||
    typeof report.manifestDigest !== "string" ||
    !isUnknownObject(report.identityDecision) ||
    typeof report.identityDecision.kind !== "string" ||
    typeof report.identityDecision.from !== "string" ||
    typeof report.identityDecision.to !== "string" ||
    typeof report.identityDecision.previousManifestDigest !== "string" ||
    typeof report.identityDecision.reason !== "string" ||
    !Array.isArray(report.documents)
  ) {
    throw new Error("closed schema report is malformed");
  }
  const documents: SchemaReportRecord[] = [];
  for (const candidate of report.documents) {
    if (
      !isUnknownObject(candidate) ||
      !isDocumentId(candidate.contractId) ||
      typeof candidate.path !== "string" ||
      typeof candidate.canonicalSha256 !== "string" ||
      typeof candidate.closedObjectSchemas !== "number" ||
      !Array.isArray(candidate.entrypoints) ||
      !candidate.entrypoints.every((entrypoint) => typeof entrypoint === "string")
    ) {
      throw new Error("closed schema report record is malformed");
    }
    documents.push({
      contractId: candidate.contractId,
      path: candidate.path,
      canonicalSha256: candidate.canonicalSha256,
      closedObjectSchemas: candidate.closedObjectSchemas,
      entrypoints: candidate.entrypoints,
    });
  }
  return {
    catalogDigest: report.catalogDigest,
    contractRevision: report.contractRevision,
    manifestDigest: report.manifestDigest,
    identityDecision: {
      kind: report.identityDecision.kind,
      from: report.identityDecision.from,
      to: report.identityDecision.to,
      previousManifestDigest: report.identityDecision.previousManifestDigest,
      reason: report.identityDecision.reason,
    },
    documents: Object.freeze(documents),
  };
}

function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`expected success, received ${result.error.code}`);
  return result.value;
}

function requireFailure<Value>(result: ContractResult<Value>): string {
  if (result.ok) throw new Error("expected a typed contract failure");
  expect(result.error.operation).toMatch(/^(boundary\.parse|manifest\.verify|schema\.validate)$/u);
  expect(result.error.expected.length).toBeGreaterThan(0);
  expect(result.error.received.length).toBeGreaterThan(0);
  expect(result.error.remedy.length).toBeGreaterThan(0);
  for (const diagnostic of [
    ...result.error.expected,
    ...result.error.received,
    result.error.remedy,
    result.error.contractId ?? "",
    result.error.contractRevision ?? "",
    result.error.instanceId ?? "",
    result.error.generation ?? "",
    result.error.correlationId ?? "",
    result.error.traceId ?? "",
  ]) {
    expect(hasTerminalControl(diagnostic)).toBe(false);
    expect(diagnostic.length).toBeLessThanOrEqual(512);
  }
  expect(Object.isFrozen(result.error)).toBe(true);
  expect(JSON.stringify(result.error)).not.toContain("sk-secret-value");
  return result.error.code;
}

function reverseObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (!isUnknownObject(value)) return value;
  const output: { [key: string]: unknown } = {};
  for (const key of Object.keys(value).toReversed()) output[key] = reverseObjectKeys(value[key]);
  return output;
}

function countClosedObjectSchemas(value: unknown): number {
  if (Array.isArray(value)) {
    return value.reduce((total, candidate) => total + countClosedObjectSchemas(candidate), 0);
  }
  if (!isUnknownObject(value)) return 0;
  let count = 0;
  if (value.type === "object") {
    if (value.additionalProperties !== false) throw new Error("open object schema detected");
    count += 1;
  }
  for (const candidate of Object.values(value)) count += countClosedObjectSchemas(candidate);
  return count;
}

function expectDeepFrozen(value: unknown, seen = new WeakSet()): void {
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  expect(Object.isFrozen(value)).toBe(true);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && "value" in descriptor) expectDeepFrozen(descriptor.value, seen);
  }
}

function hasTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}

function runInvalidVector(vector: InvalidVector): ContractResult<unknown> {
  switch (vector.kind) {
    case "json-text":
      return canonicalizeContractJson(vector.schemaId, vector.jsonText);
    case "value":
      return canonicalizeContractValue(vector.schemaId, vector.value);
    case "runtime-cycle": {
      const cycle: { self?: unknown } = {};
      cycle.self = cycle;
      return canonicalizeContractValue(vector.schemaId, cycle);
    }
  }
}

const vectors = loadVectors();
const schemaReport = loadSchemaReport();
const expectedEntrypoints = {
  CellFrame: ["CellFrame"],
  TerminalTransaction: ["CapabilitySnapshot", "ModeLease", "RouteEvidence", "TerminalTransaction"],
  accessibility: ["AccessibilitySnapshot", "BridgeAction"],
  events: ["SemanticSnapshot"],
  scenarios: ["Scenario"],
  "sytui.core": [
    "CapabilityRequest",
    "CompatibilityAxes",
    "ContractManifest",
    "ContractRevisionRecord",
    "ExtensionManifest",
    "FailureRecord",
    "FeatureRevision",
    "ResourceProfile",
    "SceneSnapshot",
    "TaskOutcome",
  ],
  traces: ["BenchmarkEnvironment", "BenchmarkResult", "TraceGap", "TraceRecord"],
} as const;

describe("SyTUI closed JSON Schema contract", () => {
  it("keeps every schema object closed and every projected entrypoint covered", () => {
    const coveredEntrypoints = new Set<string>();
    expect(schemaReport.documents).toHaveLength(7);
    for (const record of schemaReport.documents) {
      const text = readFileSync(new URL(record.path, artifactRoot), "utf8");
      const parsed = requireSuccess(parseJsonStrict(text));
      expect(parsed).toEqual(SCHEMA_DOCUMENTS[record.contractId]);
      expect(sha256Text(serializeCanonicalJson(parsed))).toBe(record.canonicalSha256);
      expect(countClosedObjectSchemas(parsed)).toBe(record.closedObjectSchemas);
      expect(record.entrypoints).toEqual(expectedEntrypoints[record.contractId]);
      expect(new Set(record.entrypoints).size).toBe(record.entrypoints.length);
      for (const entrypoint of record.entrypoints) coveredEntrypoints.add(entrypoint);
    }
    expect([...coveredEntrypoints].toSorted()).toEqual(Object.keys(SCHEMA_ENTRYPOINTS).toSorted());
    expect(vectors.cases.map((fixture) => fixture.schemaId).toSorted()).toEqual(
      Object.keys(SCHEMA_ENTRYPOINTS).toSorted(),
    );
  });

  it("records the immutable 0.1 to concrete 0.2 identity transition", () => {
    expect(schemaReport.contractRevision).toBe("sytui.core:0.2");
    expect(schemaReport.identityDecision).toEqual({
      kind: "new-minor-revision",
      from: "sytui.core:0.1",
      to: "sytui.core:0.2",
      previousManifestDigest: "504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055",
      reason: "the first concrete closed schemas replace provisional identity records",
    });
    expect(vectors.schemaCatalogDigest).toBe(schemaReport.catalogDigest);
  });

  it("matches every concrete schema hash to the current trusted manifest", () => {
    const manifest = readJson(manifestUrl);
    if (!isUnknownObject(manifest) || !isUnknownObject(manifest.schemaHashes)) {
      throw new Error("current manifest is malformed");
    }
    expect(manifest.manifestDigest).toBe(schemaReport.manifestDigest);
    for (const record of schemaReport.documents) {
      expect(manifest.schemaHashes[record.contractId]).toBe(record.canonicalSha256);
    }
  });

  it("deeply freezes documents, definitions, arrays, and entrypoint records", () => {
    expectDeepFrozen(SCHEMA_DOCUMENTS);
    expectDeepFrozen(SCHEMA_ENTRYPOINTS);
    expect(() => {
      Object.defineProperty(SCHEMA_DOCUMENTS["sytui.core"].$defs, "Injected", {
        value: { type: "null" },
      });
    }).toThrow(/object is not extensible|Cannot define property/u);
    expect(() => {
      Object.defineProperty(SCHEMA_ENTRYPOINTS.SceneSnapshot, "definition", {
        value: "Injected",
      });
    }).toThrow(/Cannot redefine property|object is not extensible/u);
  });
});

describe("SyTUI canonical boundary values", () => {
  it.each(vectors.cases)("round trips canonical vector $id with a stable hash", (fixture) => {
    const first = requireSuccess(canonicalizeContractValue(fixture.schemaId, fixture.value));
    const reordered = requireSuccess(
      canonicalizeContractValue(fixture.schemaId, reverseObjectKeys(fixture.value)),
    );
    const roundTrip = requireSuccess(
      canonicalizeContractJson(fixture.schemaId, fixture.canonicalJson),
    );

    expect(first.canonicalJson).toBe(fixture.canonicalJson);
    expect(first.sha256).toBe(fixture.sha256);
    expect(reordered.sha256).toBe(fixture.sha256);
    expect(roundTrip.sha256).toBe(fixture.sha256);
    const validated = requireSuccess(validateContractValue(fixture.schemaId, fixture.value));
    expect(Object.isFrozen(validated)).toBe(true);
  });

  it("uses RFC 8785 string ordering and ECMAScript number serialization", () => {
    const parsed = requireSuccess(
      parseJsonStrict('{"numbers":[1e-7,4.50,0.002,-0],"\\r":"carriage","1":"one","€":"euro"}'),
    );
    expect(serializeCanonicalJson(parsed)).toBe(
      '{"\\r":"carriage","1":"one","numbers":[1e-7,4.5,0.002,0],"€":"euro"}',
    );
  });
});

describe("SyTUI malformed boundary rejection", () => {
  it.each(vectors.invalidCases)("rejects $id before canonical hashing", (fixture) => {
    const before = fixture.kind === "value" ? JSON.stringify(fixture.value) : null;
    const result = runInvalidVector(fixture);
    expect(requireFailure(result)).toBe(fixture.expectedCode);
    const after = fixture.kind === "value" ? JSON.stringify(fixture.value) : null;
    expect(after).toBe(before);
  });

  it("leaves a prior accepted value and hash unchanged after rejection", () => {
    const acceptedFixture = vectors.cases.find((fixture) => fixture.schemaId === "SceneSnapshot");
    const rejectedFixture = vectors.invalidCases.find(
      (fixture) => fixture.id === "dangling-scene-child" && fixture.kind === "value",
    );
    expect(acceptedFixture).toBeDefined();
    expect(rejectedFixture).toBeDefined();
    if (
      acceptedFixture === undefined ||
      rejectedFixture === undefined ||
      rejectedFixture.kind !== "value"
    ) {
      throw new Error("state preservation fixtures are missing");
    }
    const before = requireSuccess(
      canonicalizeContractValue(acceptedFixture.schemaId, acceptedFixture.value),
    );
    expect(
      requireFailure(canonicalizeContractValue(rejectedFixture.schemaId, rejectedFixture.value)),
    ).toBe(rejectedFixture.expectedCode);
    const after = requireSuccess(
      canonicalizeContractValue(acceptedFixture.schemaId, acceptedFixture.value),
    );
    expect(after.sha256).toBe(before.sha256);
    expect(after.canonicalJson).toBe(before.canonicalJson);
  });

  it("redacts secret-like unknown field names from typed failures", () => {
    const scene = vectors.cases.find((fixture) => fixture.schemaId === "SceneSnapshot");
    if (scene === undefined || !isUnknownObject(scene.value))
      throw new Error("scene fixture is missing");
    const result = canonicalizeContractValue("SceneSnapshot", {
      ...scene.value,
      "sk-secret-value": true,
    });
    expect(requireFailure(result)).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
  });

  it("summarizes terminal-control and oversized field names in diagnostics", () => {
    const scene = vectors.cases.find((fixture) => fixture.schemaId === "SceneSnapshot");
    if (scene === undefined || !isUnknownObject(scene.value)) {
      throw new Error("scene fixture is missing");
    }
    const hostileKey = `future\u001b[31m\u009b${"x".repeat(1024)}`;
    const result = canonicalizeContractValue("SceneSnapshot", {
      ...scene.value,
      [hostileKey]: true,
    });
    expect(requireFailure(result)).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
    if (result.ok) throw new Error("hostile field unexpectedly passed");
    const diagnostic = [
      ...result.error.expected,
      ...result.error.received,
      result.error.remedy,
    ].join(" ");
    expect(diagnostic).not.toContain("[31m");
    expect(diagnostic).not.toContain("x".repeat(128));
  });

  it("rejects hostile arrays without invoking dynamic methods or accessors", () => {
    let methodInvoked = false;
    const customMethod = [1, 2];
    Object.defineProperty(customMethod, "map", {
      enumerable: false,
      value: () => {
        methodInvoked = true;
        throw new Error("must not run");
      },
    });
    expect(requireFailure(normalizeJsonValue(customMethod))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(methodInvoked).toBe(false);

    let accessorInvoked = false;
    const accessor: unknown[] = [];
    Object.defineProperty(accessor, "0", {
      enumerable: true,
      get: () => {
        accessorInvoked = true;
        return 1;
      },
    });
    expect(requireFailure(normalizeJsonValue(accessor))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(accessorInvoked).toBe(false);

    const withSymbol = [1];
    Object.defineProperty(withSymbol, Symbol("field"), { value: 2 });
    const withCustomKey = [1];
    Object.defineProperty(withCustomKey, "field", { value: 2 });
    const sparse: unknown[] = [];
    sparse.length = 1;
    for (const candidate of [withSymbol, withCustomKey, sparse, [undefined]]) {
      expect(requireFailure(normalizeJsonValue(candidate))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    }
    const overBudget: unknown[] = [];
    overBudget.length = 1_048_577;
    expect(requireFailure(normalizeJsonValue(overBudget))).toBe("SYTUI_BOUNDARY_LIMIT_EXCEEDED");

    const shared = Array.from({ length: 1024 }, () => null);
    const traversalOverBudget = Array.from({ length: 1024 }, () => shared);
    expect(requireFailure(normalizeJsonValue(traversalOverBudget))).toBe(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  });

  it("enforces trusted manifest invariants after closed structural validation", () => {
    const verified = requireSuccess(verifyManifest(readJson(manifestUrl)));
    expect(requireSuccess(validateContractValue("ContractManifest", verified))).toEqual(verified);

    const cases: readonly ContractManifest[] = [
      { ...verified, revisions: verified.revisions.toReversed() },
      { ...verified, semanticHash: "f".repeat(64) },
      { ...verified, vectorSetDigest: "e".repeat(64) },
      { ...verified, manifestDigest: "d".repeat(64) },
    ];
    for (const candidate of cases) {
      expect(requireFailure(validateContractValue("ContractManifest", candidate))).toMatch(
        /^SYTUI_(?:HASH_MISMATCH|MANIFEST_MALFORMED)$/u,
      );
    }

    const changed: ContractManifest = {
      ...verified,
      optionalFeatures: [
        ...verified.optionalFeatures,
        { featureId: "future-critical", revision: "0.1" },
      ],
    };
    const selfConsistent: ContractManifest = {
      ...changed,
      manifestDigest: computeManifestDigest(changed),
    };
    const before = serializeCanonicalJson(requireSuccess(normalizeJsonValue(selfConsistent)));
    expect(requireFailure(validateContractValue("ContractManifest", selfConsistent))).toBe(
      "SYTUI_HASH_MISMATCH",
    );
    expect(serializeCanonicalJson(requireSuccess(normalizeJsonValue(selfConsistent)))).toBe(before);
  });

  it("freezes complete redacted public error context without retaining cause text", () => {
    const result = contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      expected: ["safe input"],
      received: ["rejected input"],
      remedy: "correct the input",
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: "0.2",
        instanceId: "7",
        generation: "8",
        correlationId: "9",
        traceId: "10",
        cause: redactedCauseMetadata(new Error("sk-secret-value\u001b")),
      }),
    });
    if (result.ok) throw new Error("failure helper returned success");
    expect(result.error).toMatchObject({
      contractId: "sytui.core",
      contractRevision: "0.2",
      instanceId: "7",
      generation: "8",
      correlationId: "9",
      traceId: "10",
      cause: { kind: "error", name: "Error", redacted: true },
    });
    expect(JSON.stringify(result.error)).not.toContain("sk-secret-value");
    expect(Object.isFrozen(result.error.cause)).toBe(true);
  });

  it("rejects excessive direct-value depth before schema traversal", () => {
    let nested: unknown = null;
    for (let depth = 0; depth < 514; depth += 1) nested = { child: nested };
    expect(requireFailure(canonicalizeContractValue("ResourceProfile", nested))).toBe(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  });
});

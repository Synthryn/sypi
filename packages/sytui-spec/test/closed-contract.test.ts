import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  canonicalizeContractJson,
  canonicalizeContractValue,
  SCHEMA_DOCUMENTS,
  SCHEMA_ENTRYPOINTS,
  sha256Text,
  type ContractResult,
  type ContractSchemaId,
} from "../src/index.ts";
import { parseJsonStrict, serializeCanonicalJson } from "../src/json.ts";
import { validateContractValue } from "../src/validation.ts";

const artifactRoot = new URL("../../../spec/sytui/", import.meta.url);
const vectorsUrl = new URL("canonical-values.json", artifactRoot);
const reportUrl = new URL("closed-schema-report.json", artifactRoot);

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
  readonly acceptedIdentityManifestDigest: string;
  readonly acceptedIdentityMutated: boolean;
  readonly documents: readonly SchemaReportRecord[];
}

function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, "utf8"));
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
    artifact.fixtureRevision !== "0.1" ||
    artifact.contractRevision !== "sytui.core:0.1" ||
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
    report.reportRevision !== "0.1" ||
    report.schemaDialect !== "https://json-schema.org/draft/2020-12/schema" ||
    report.closure !== "additionalProperties-false-on-every-object-schema" ||
    typeof report.catalogDigest !== "string" ||
    typeof report.acceptedIdentityManifestDigest !== "string" ||
    typeof report.acceptedIdentityMutated !== "boolean" ||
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
    acceptedIdentityManifestDigest: report.acceptedIdentityManifestDigest,
    acceptedIdentityMutated: report.acceptedIdentityMutated,
    documents: Object.freeze(documents),
  };
}

function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`expected success, received ${result.error.code}`);
  return result.value;
}

function requireFailure<Value>(result: ContractResult<Value>): string {
  if (result.ok) throw new Error("expected a typed contract failure");
  expect(result.error.operation).toMatch(/^(boundary\.parse|schema\.validate)$/);
  expect(result.error.expected.length).toBeGreaterThan(0);
  expect(result.error.received.length).toBeGreaterThan(0);
  expect(result.error.remedy.length).toBeGreaterThan(0);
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
      for (const entrypoint of record.entrypoints) coveredEntrypoints.add(entrypoint);
    }
    expect([...coveredEntrypoints].toSorted()).toEqual(Object.keys(SCHEMA_ENTRYPOINTS).toSorted());
    expect(vectors.cases.map((fixture) => fixture.schemaId).toSorted()).toEqual(
      Object.keys(SCHEMA_ENTRYPOINTS).toSorted(),
    );
  });

  it("preserves the accepted P0-02 manifest and trusted ledger identity", () => {
    expect(schemaReport.acceptedIdentityManifestDigest).toBe(
      "504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055",
    );
    expect(schemaReport.acceptedIdentityMutated).toBe(false);
    expect(vectors.schemaCatalogDigest).toBe(schemaReport.catalogDigest);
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

  it("rejects excessive direct-value depth before schema traversal", () => {
    let nested: unknown = null;
    for (let depth = 0; depth < 514; depth += 1) nested = { child: nested };
    expect(requireFailure(canonicalizeContractValue("ResourceProfile", nested))).toBe(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  });
});

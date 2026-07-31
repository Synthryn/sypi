import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface EditCase {
  readonly id: string;
  readonly operationKind: "anchor" | "range" | "insert" | "create" | "rewrite" | "ast";
  readonly prompt: string;
  readonly input: Readonly<Record<string, string>>;
  readonly expected: Readonly<Record<string, string>>;
}

interface EditCorpus {
  readonly schemaVersion: number;
  readonly cases: readonly EditCase[];
}

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), "edit-baseline.json");

function readCorpus(): EditCorpus {
  const parsed: unknown = JSON.parse(readFileSync(fixturePath, "utf8"));
  if (!isCorpus(parsed)) throw new Error("invalid edit baseline fixture");
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiles(value: unknown): value is Readonly<Record<string, string>> {
  return isRecord(value) && Object.values(value).every((content) => typeof content === "string");
}

function isCase(value: unknown): value is EditCase {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    isOperationKind(value["operationKind"]) &&
    typeof value["prompt"] === "string" &&
    isFiles(value["input"]) &&
    isFiles(value["expected"])
  );
}

function isOperationKind(value: unknown): value is EditCase["operationKind"] {
  return (
    value === "anchor" ||
    value === "range" ||
    value === "insert" ||
    value === "create" ||
    value === "rewrite" ||
    value === "ast"
  );
}

function isCorpus(value: unknown): value is EditCorpus {
  return (
    isRecord(value) &&
    value["schemaVersion"] === 1 &&
    Array.isArray(value["cases"]) &&
    value["cases"].every(isCase)
  );
}

describe("edit baseline fixtures", () => {
  it("keeps deterministic source and expected trees for every shared case", () => {
    const corpus = readCorpus();

    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.cases.map((fixture) => fixture.id)).toEqual([
      "single-line-timeout",
      "in-function-median",
      "new-file-module",
      "new-method-peek",
      "multi-file-version",
      "multi-file-registration",
      "multi-file-config-rollout",
      "module-format-conversion",
      "guard-optional-callback",
    ]);
    for (const fixture of corpus.cases) {
      expect(fixture.prompt).not.toMatch(/\b(anchor|range|insert|create|rewrite)\b/iu);
      expect(Object.keys(fixture.input)).not.toEqual([]);
      expect(Object.keys(fixture.expected)).not.toEqual([]);
    }
  });

  it("assigns each structural operation kind to a disjoint fixture", () => {
    const corpus = readCorpus();
    const structural = corpus.cases.filter((fixture) => fixture.operationKind !== "anchor");

    expect(structural.map((fixture) => fixture.operationKind)).toEqual([
      "range",
      "create",
      "insert",
      "rewrite",
      "ast",
    ]);

    const paths = new Set<string>();
    for (const fixture of structural) {
      const fixturePaths = new Set([
        ...Object.keys(fixture.input),
        ...Object.keys(fixture.expected),
      ]);
      for (const path of fixturePaths) expect(paths.has(path)).toBe(false);
      fixturePaths.forEach((path) => paths.add(path));
    }
  });

  it("keeps multi-file batches deterministic and distinct", () => {
    const corpus = readCorpus();
    const batches = corpus.cases.filter((fixture) => fixture.id.startsWith("multi-file-"));

    expect(batches.map((fixture) => fixture.id)).toEqual([
      "multi-file-version",
      "multi-file-registration",
      "multi-file-config-rollout",
    ]);
    expect(batches.map((fixture) => Object.keys(fixture.expected).length)).toEqual([3, 4, 3]);

    const paths = new Set<string>();
    for (const batch of batches) {
      const batchPaths = new Set([...Object.keys(batch.input), ...Object.keys(batch.expected)]);
      for (const path of batchPaths) {
        expect(paths.has(path)).toBe(false);
        paths.add(path);
      }
    }
  });
});

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface EditCase {
  readonly id: string;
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
    typeof value["prompt"] === "string" &&
    isFiles(value["input"]) &&
    isFiles(value["expected"])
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
    ]);
    for (const fixture of corpus.cases) {
      expect(fixture.prompt).not.toMatch(/\b(anchor|range|insert|create)\b/iu);
      expect(Object.keys(fixture.input)).not.toEqual([]);
      expect(Object.keys(fixture.expected)).not.toEqual([]);
    }
  });
});

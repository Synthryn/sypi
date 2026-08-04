import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, testStatePath, type Harness } from "./harness.ts";
import {
  readCatalog,
  readCatalogFile,
  type ExtensionIndex,
  type IndexEntry,
} from "../src/core/catalog/index.ts";

function requireEntry(index: ExtensionIndex, name: string): IndexEntry {
  const entry = index.extensions.find((candidate) => candidate.name === name);
  expect(entry).toBeDefined();
  if (entry === undefined) throw new Error(`catalog missing ${name}`);
  return entry;
}

function writeIndexFile(path: string, index: unknown): void {
  writeFileSync(path, `${JSON.stringify(index, null, 2)}\n`);
}

describe("product extension catalog", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("seeds 38 validated entries from the bundled index.json", () => {
    harness = createHarness();
    const index = readCatalog(harness.cwd);
    expect(index.version).toBe(1);
    expect(index.extensions).toHaveLength(38);
    const swagger = requireEntry(index, "swagger");
    expect(swagger).toMatchObject({
      extension: "@synthryn/sypi-swagger",
      summary: "bounded OpenAPI document loading and compact endpoint queries",
      extensionApi: ">=0.2 <0.3",
      official: true,
    });
    expect(swagger.source).toMatchObject({
      kind: "remote",
      spec: "npm:@synthryn/sypi-swagger@0.3.0",
    });
    expect(swagger.source.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+={0,2}$/);
    expect(swagger.requirements).toContainEqual({ kind: "system-tool", name: "npm" });
  });

  it("returns undefined for absent, malformed, or schema-violating files", () => {
    harness = createHarness();
    expect(readCatalogFile(testStatePath("absent.json"))).toBeUndefined();
    writeFileSync(testStatePath("not-json.json"), "{ not json");
    expect(readCatalogFile(testStatePath("not-json.json"))).toBeUndefined();
    writeIndexFile(testStatePath("wrong-version.json"), { version: 2, extensions: [] });
    expect(readCatalogFile(testStatePath("wrong-version.json"))).toBeUndefined();
  });

  it("rejects an official entry that breaks the release contract", () => {
    harness = createHarness();
    const seed = readCatalog(harness.cwd);
    const official = requireEntry(seed, "swagger");

    // An official entry without both range ends fails closed.
    const missingRange = { ...official, extensionApi: ">=0.2" };
    writeIndexFile(testStatePath("missing-range.json"), {
      version: 1,
      extensions: [missingRange],
    });
    expect(readCatalogFile(testStatePath("missing-range.json"))).toBeUndefined();

    // An official entry without its requirements list is a schema violation.
    const { requirements: _requirements, ...withoutRequirements } = official;
    writeIndexFile(testStatePath("without-requirements.json"), {
      version: 1,
      extensions: [withoutRequirements],
    });
    expect(readCatalogFile(testStatePath("without-requirements.json"))).toBeUndefined();
  });

  it("global state wins over the seed and unshipped entries are dropped", () => {
    harness = createHarness();
    const seed = readCatalog(harness.cwd);
    const swagger = requireEntry(seed, "swagger");
    const mysql = { ...swagger, name: "mysql", extension: "sypi-mysql" };
    const stateDir = testStatePath("ext");
    mkdirSync(stateDir, { recursive: true });
    writeIndexFile(join(stateDir, "index.json"), {
      version: 1,
      extensions: [swagger, mysql],
    });
    const index = readCatalog(harness.cwd);
    expect(index.extensions).toHaveLength(1);
    expect(index.extensions[0]?.name).toBe("swagger");
  });

  it("a trusted project override wins over the global layer; untrusted ignores it", () => {
    harness = createHarness();
    const seed = readCatalog(harness.cwd);
    const swagger = requireEntry(seed, "swagger");
    const overrideDir = join(harness.cwd, ".sypi", "ext");
    mkdirSync(overrideDir, { recursive: true });
    writeIndexFile(join(overrideDir, "index.json"), { version: 1, extensions: [swagger] });

    expect(readCatalog(harness.cwd).extensions).toHaveLength(38);
    expect(readCatalog(harness.cwd, true).extensions).toHaveLength(1);
  });
});

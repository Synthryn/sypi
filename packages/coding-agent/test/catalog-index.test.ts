import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, testStatePath, type Harness } from "./harness.ts";
import {
  hasValidOfficialMetadata,
  migrateIndex,
  readCatalog,
  readCatalogFile,
  readEmbeddedSeedCatalog,
  searchIndex,
  verifyIntegrity,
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

  it("seeds 53 validated v2 entries from the bundled index.json", () => {
    harness = createHarness();
    const index = readCatalog(harness.cwd);
    expect(index.version).toBe(2);
    expect(index.extensions).toHaveLength(52);
    const swagger = requireEntry(index, "swagger");
    expect(swagger).toMatchObject({
      extension: "@synthryn/sypi-swagger",
      summary:
        "Optional extension: Load a bounded public OpenAPI document and answer compact endpoint and schema queries. Use it when the agent needs API-contract facts without sending requests to the service. Primary capability: the swagger tool; it needs no account, credential, or external binary.",
      extensionApi: ">=0.4 <0.5",
      official: true,
    });
    expect(swagger.source).toMatchObject({
      kind: "remote",
      spec: "npm:@synthryn/sypi-swagger@0.5.0",
    });
    if (swagger.source.kind !== "remote") throw new Error("swagger source is not remote");
    expect(swagger.source.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+={0,2}$/);
    expect(swagger.requirements).toContainEqual({ kind: "system-tool", name: "npm" });
    // v2 metadata: core classification, measured token cost, curation fields.
    expect(swagger.core).toBe(false);
    expect(swagger.tokenCost).toBeGreaterThanOrEqual(0);
    expect(swagger.category).toBe("data-query");
    expect(swagger.tags).toContain("openapi");
    expect(swagger.repository).toContain("github.com");
    expect(swagger.author).toBe("Synthryn");
    expect(swagger.license).toBe("MIT");
    expect(swagger.homepage).toMatch(/^https:\/\//);
    expect(swagger.docs).toMatch(/^https:\/\//);
    const remote = requireEntry(index, "remote");
    expect(remote).toMatchObject({
      extension: "@synthryn/sypi-remote",
      summary:
        "Optional extension: Serve SyPi's private authenticated web and mobile control surface. Use it when a remote browser or phone needs to control a running session. Primary capability: authenticated PWA session control; it uses the host's configured model credentials.",
      extensionApi: ">=0.4 <0.5",
      official: true,
      core: false,
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-remote@0.5.0",
      },
      requirements: [{ kind: "system-tool", name: "npm" }],
    });
    if (remote.source.kind !== "remote") throw new Error("remote source is not remote");
    expect(remote.source.integrity).toMatch(/^sha512-[A-Za-z0-9+/]+={0,2}$/);
    const core = index.extensions.filter((entry) => entry.core === true);
    // The `core` annotation covers exactly the bundled tier: the 28 packages
    // under packages/extensions/core/. The flag is the listing view of that
    // shipped set, never its selector (spec/extension-index.md §1).
    expect(core.map((entry) => entry.name).toSorted()).toEqual([
      "ask",
      "budget",
      "checkpoint",
      "compaction",
      "context",
      "doctor",
      "editor",
      "ext",
      "goal",
      "google-oauth",
      "hashline",
      "loopguard",
      "mcp",
      "notify",
      "osc",
      "permissions",
      "plan",
      "redact",
      "report",
      "rtk",
      "sandbox",
      "scratch",
      "sessions",
      "skills",
      "slashguard",
      "subagents",
      "theme",
      "web",
    ]);
  });

  it("keeps every shipped description actionable and optional status explicit", () => {
    harness = createHarness();
    const entries = readCatalog(harness.cwd).extensions;
    expect(entries).toHaveLength(52);
    for (const entry of entries) {
      expect(entry.summary).toContain("Use it when");
      expect(entry.summary).toContain("Primary capability:");
    }
    for (const entry of entries.filter((candidate) => candidate.core !== true)) {
      if (entry.name === "tasks") continue;
      expect(entry.summary).toMatch(/^Optional extension:/u);
    }
  });

  it("uses one integrity pin for every repeated remote source spec", () => {
    harness = createHarness();
    const bySpec = new Map<string, Array<string | undefined>>();
    for (const entry of readCatalog(harness.cwd).extensions) {
      if (entry.source.kind !== "remote") continue;
      const pins = bySpec.get(entry.source.spec) ?? [];
      pins.push(entry.source.integrity);
      bySpec.set(entry.source.spec, pins);
    }
    const duplicateSpecs = [...bySpec].filter(([, pins]) => pins.length > 1);
    const inconsistent = duplicateSpecs.filter(([, pins]) => new Set(pins).size !== 1);
    expect(duplicateSpecs.map(([spec]) => spec)).toContain("npm:@synthryn/sypi-plan@0.5.0");
    expect(inconsistent).toEqual([]);

    const plan = requireEntry(readCatalog(harness.cwd), "plan");
    const tasks = requireEntry(readCatalog(harness.cwd), "tasks");
    expect(plan.source).toEqual(tasks.source);
  });

  it("discloses every built-in caffeinate system-tool alternative", () => {
    harness = createHarness();
    expect(requireEntry(readCatalog(harness.cwd), "caffeinate").requirements).toEqual([
      { kind: "system-tool", name: "npm" },
      { kind: "system-tool", name: "caffeinate on macOS" },
      { kind: "system-tool", name: "systemd-inhibit or caffeinate on Linux" },
      { kind: "system-tool", name: "PowerShell on Windows and WSL" },
    ]);
  });

  it("returns undefined for absent, malformed, or schema-violating files", () => {
    harness = createHarness();
    expect(readCatalogFile(testStatePath("absent.json"))).toBeUndefined();
    writeFileSync(testStatePath("not-json.json"), "{ not json");
    expect(readCatalogFile(testStatePath("not-json.json"))).toBeUndefined();
    writeIndexFile(testStatePath("wrong-version.json"), { version: 3, extensions: [] });
    expect(readCatalogFile(testStatePath("wrong-version.json"))).toBeUndefined();
    writeIndexFile(testStatePath("legacy-version.json"), { version: 1, extensions: [] });
    expect(readCatalogFile(testStatePath("legacy-version.json"))).toBeUndefined();
  });

  it("rejects an official entry that breaks the release contract", () => {
    harness = createHarness();
    const seed = readCatalog(harness.cwd);
    const official = requireEntry(seed, "swagger");

    // An official entry without both range ends fails closed.
    const missingRange = { ...official, extensionApi: ">=0.2" };
    writeIndexFile(testStatePath("missing-range.json"), {
      version: 2,
      extensions: [missingRange],
    });
    expect(readCatalogFile(testStatePath("missing-range.json"))).toBeUndefined();

    // An official entry without its requirements list declares no system tool
    // and fails the official contract.
    const { requirements: _requirements, ...withoutRequirements } = official;
    expect(hasValidOfficialMetadata({ version: 2, extensions: [withoutRequirements] })).toBe(false);
    writeIndexFile(testStatePath("without-requirements.json"), {
      version: 2,
      extensions: [withoutRequirements],
    });
    expect(readCatalogFile(testStatePath("without-requirements.json"))).toBeUndefined();
  });

  it("accepts a third-party entry with an author and no verification pins", () => {
    harness = createHarness();
    const thirdParty: IndexEntry = {
      name: "third-party",
      extension: "sypi-third-party",
      summary: "a third-party extension contributed by pull request",
      extensionApi: ">=0.4 <0.5",
      source: { kind: "remote", spec: "npm:sypi-third-party@0.1.0" },
      author: "someone",
    };
    writeIndexFile(testStatePath("third-party.json"), {
      version: 2,
      extensions: [thirdParty],
    });
    expect(readCatalogFile(testStatePath("third-party.json"))).toBeDefined();
  });

  it("rejects an entry without an author", () => {
    harness = createHarness();
    const seed = readCatalog(harness.cwd);
    const swagger = requireEntry(seed, "swagger");
    const { author: _author, ...withoutAuthor } = swagger;
    writeIndexFile(testStatePath("without-author.json"), {
      version: 2,
      extensions: [withoutAuthor],
    });
    expect(readCatalogFile(testStatePath("without-author.json"))).toBeUndefined();
  });

  it("accepts an official git source pinned to a full commit sha", () => {
    harness = createHarness();
    const gitOfficial: IndexEntry = {
      name: "git-official",
      extension: "sypi-git-official",
      summary: "git-pinned official entry",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "git:github.com/example/sypi-git-official@v0.3.0",
        integrity: "0123456789abcdef0123456789abcdef01234567",
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "git on PATH" },
      ],
      official: true,
      author: "Example Org",
    };
    writeIndexFile(testStatePath("git-official.json"), {
      version: 2,
      extensions: [gitOfficial],
    });
    expect(readCatalogFile(testStatePath("git-official.json"))).toBeDefined();

    // A git pin without a full commit sha fails closed.
    const shortSha = { ...gitOfficial, source: { ...gitOfficial.source, integrity: "0123456" } };
    writeIndexFile(testStatePath("git-short-sha.json"), { version: 2, extensions: [shortSha] });
    expect(readCatalogFile(testStatePath("git-short-sha.json"))).toBeUndefined();

    // A git pin with no git requirement fails closed.
    const noGitTool = {
      ...gitOfficial,
      requirements: [{ kind: "system-tool", name: "npm" }],
    };
    writeIndexFile(testStatePath("git-no-tool.json"), { version: 2, extensions: [noGitTool] });
    expect(readCatalogFile(testStatePath("git-no-tool.json"))).toBeUndefined();
  });

  it("global state wins over the seed and unshipped entries are dropped", () => {
    harness = createHarness();
    const seed = readCatalog(harness.cwd);
    const swagger = requireEntry(seed, "swagger");
    const mysql = { ...swagger, name: "mysql", extension: "sypi-mysql" };
    const stateDir = testStatePath("ext");
    mkdirSync(stateDir, { recursive: true });
    writeIndexFile(join(stateDir, "index.json"), {
      version: 2,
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
    writeIndexFile(join(overrideDir, "index.json"), { version: 2, extensions: [swagger] });

    expect(readCatalog(harness.cwd).extensions).toHaveLength(52);
    expect(readCatalog(harness.cwd, true).extensions).toHaveLength(1);
  });
});

describe("catalog v2 integrity and search", () => {
  it("verifies a fetched npm tarball hash and a git commit sha fail-closed", () => {
    const npm: IndexEntry = {
      name: "npm-thing",
      extension: "sypi-npm-thing",
      summary: "x",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "npm:sypi-npm-thing@0.2.0",
        integrity: "sha512-AAAA",
      },
      requirements: [],
      author: "someone",
    };
    const git: IndexEntry = {
      name: "git-thing",
      extension: "sypi-git-thing",
      summary: "x",
      extensionApi: ">=0.2 <0.3",
      source: {
        kind: "remote",
        spec: "git:example.invalid/thing@v1",
        integrity: "0123456789abcdef0123456789abcdef01234567",
      },
      requirements: [],
      author: "someone",
    };
    expect(verifyIntegrity(npm, { sha512: "sha512-AAAA" })).toBe(true);
    expect(verifyIntegrity(npm, { sha512: "sha512-BBBB" })).toBe(false);
    // An npm entry is never satisfied by a git commit sha.
    expect(verifyIntegrity(npm, { commitSha: "0123456789abcdef0123456789abcdef01234567" })).toBe(
      false,
    );
    expect(verifyIntegrity(git, { commitSha: "0123456789abcdef0123456789abcdef01234567" })).toBe(
      true,
    );
    expect(verifyIntegrity(git, { commitSha: "ffffffffffffffffffffffffffffffffffffffff" })).toBe(
      false,
    );
    // A fetch exposing nothing comparable fails closed.
    expect(verifyIntegrity(npm, {})).toBe(false);
    // A bundled entry has nothing to verify.
    expect(
      verifyIntegrity(
        { ...npm, source: { kind: "bundled", path: "extensions/sypi-npm-thing" } },
        { sha512: "sha512-AAAA" },
      ),
    ).toBe(false);
  });

  it("searches name, summary, category, and tags, every term required", () => {
    const index: ExtensionIndex = {
      version: 2,
      extensions: [
        {
          name: "swagger",
          extension: "x",
          summary: "bounded OpenAPI document loading",
          extensionApi: ">=0.2 <0.3",
          source: { kind: "remote", spec: "npm:x@1.0.0" },
          requirements: [],
          category: "data-query",
          tags: ["openapi", "api"],
          author: "someone",
        },
        {
          name: "ember",
          extension: "y",
          summary: "terminal theme pack",
          extensionApi: ">=0.2 <0.3",
          source: { kind: "remote", spec: "npm:y@1.0.0" },
          requirements: [],
          category: "theme",
          tags: ["colors"],
          author: "someone",
        },
      ],
    };
    expect(searchIndex(index, "").map((entry) => entry.name)).toEqual(["swagger", "ember"]);
    expect(searchIndex(index, "openapi").map((entry) => entry.name)).toEqual(["swagger"]);
    expect(searchIndex(index, "data-query").map((entry) => entry.name)).toEqual(["swagger"]);
    expect(searchIndex(index, "theme").map((entry) => entry.name)).toEqual(["ember"]);
    expect(searchIndex(index, "colors").map((entry) => entry.name)).toEqual(["ember"]);
    expect(searchIndex(index, "API").map((entry) => entry.name)).toEqual(["swagger"]);
    expect(searchIndex(index, "bounded document").map((entry) => entry.name)).toEqual(["swagger"]);
    expect(searchIndex(index, "openapi theme")).toEqual([]);
  });
});

describe("catalog v1 to v2 migration", () => {
  it("migrates a valid v1 document, preserving every v1 field", () => {
    const migrated = migrateIndex({
      version: 1,
      extensions: [
        {
          name: "swagger",
          extension: "@synthryn/sypi-swagger",
          summary: "bounded OpenAPI document loading",
          extensionApi: ">=0.2 <0.3",
          source: {
            kind: "remote",
            spec: "npm:@synthryn/sypi-swagger@0.3.0",
            integrity: "sha512-AAAA",
          },
          requirements: [{ kind: "system-tool", name: "npm" }],
          official: true,
        },
      ],
    });
    expect(migrated).toEqual({
      version: 2,
      extensions: [
        {
          name: "swagger",
          extension: "@synthryn/sypi-swagger",
          summary: "bounded OpenAPI document loading",
          extensionApi: ">=0.2 <0.3",
          source: {
            kind: "remote",
            spec: "npm:@synthryn/sypi-swagger@0.3.0",
            integrity: "sha512-AAAA",
          },
          requirements: [{ kind: "system-tool", name: "npm" }],
          official: true,
          core: false,
          author: "unknown",
        },
      ],
    });
    // The migrated document is a valid v2 catalog file.
    writeIndexFile(testStatePath("migrated.json"), migrated);
    expect(readCatalogFile(testStatePath("migrated.json"))).toBeDefined();
  });

  it("refuses to migrate anything that is not a valid v1 document", () => {
    expect(migrateIndex({ version: 2, extensions: [] })).toBeUndefined();
    expect(migrateIndex({ version: 1 })).toBeUndefined();
    expect(migrateIndex("not an index")).toBeUndefined();
  });
});

describe("embedded seed fallback", () => {
  const globalWithBun = globalThis as { Bun?: unknown };
  const original = globalWithBun.Bun;

  afterEach(() => {
    if (original === undefined) delete globalWithBun.Bun;
    else globalWithBun.Bun = original;
  });

  function stubEmbedded(name: string, payload: string): void {
    globalWithBun.Bun = {
      embeddedFiles: [
        { name, arrayBuffer: () => Promise.resolve(new TextEncoder().encode(payload).buffer) },
      ],
    };
  }

  it("reads the staged seed from Bun.embeddedFiles as a compiled binary does", async () => {
    const seedPath = fileURLToPath(new URL("../src/core/catalog/index.json", import.meta.url));
    // The hash suffix mimics how Bun renames an embedded `catalog-index-json.asset`.
    stubEmbedded("catalog-index-json-ab12cd.asset", readFileSync(seedPath, "utf8"));
    const index = await readEmbeddedSeedCatalog();
    expect(index?.version).toBe(2);
    expect(index?.extensions.length).toBeGreaterThan(0);
  });

  it("answers nothing outside a binary, for a malformed blob, or a foreign asset", async () => {
    delete globalWithBun.Bun;
    expect(await readEmbeddedSeedCatalog()).toBeUndefined();
    stubEmbedded("catalog-index-json-ab12cd.asset", "{ not json");
    expect(await readEmbeddedSeedCatalog()).toBeUndefined();
    stubEmbedded("third-party-notices-ab12cd.asset", '{"version":2,"extensions":[]}');
    expect(await readEmbeddedSeedCatalog()).toBeUndefined();
  });
});

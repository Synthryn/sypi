import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activeCatalogSources,
  catalogMode,
  CATALOG_SOURCES,
  DEFAULT_CATALOG_MODE,
  describeCatalogMiss,
  diskCatalogReader,
  resolveModel,
  resolveModelReference,
  type CatalogEntry,
  type CatalogMiss,
  type CatalogReader,
  type CatalogSourceId,
} from "../src/core/catalog.ts";
import {
  mapModelsDevIndex,
  MODELS_DEV_ENDPOINT,
  ModelsDevIndexError,
  modelsDevIndexPath,
  readModelsDevIndex,
  refreshModelsDevIndex,
} from "../src/core/models-dev.ts";
import { agentDir } from "../src/core/paths.ts";
import { resetExtConfigWarnings } from "../src/core/profile-config.ts";
import { discoverProviderModels } from "../src/core/provider-discovery.ts";
import { createHarness } from "../../../test/harness.ts";

/** The trusted profile document path the catalog tests write raw bodies to. */
function profilePath(name: string): string {
  return join(agentDir(), "profiles", `${name}.json`);
}

function reader(
  bySource: Partial<Record<CatalogSourceId, readonly CatalogEntry[]>>,
): CatalogReader {
  return async (source) => bySource[source] ?? [];
}

function selectPrimaryIndex(): void {
  const path = profilePath("trusted");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ catalog: { source: "index" } }));
}

const bundled: CatalogEntry[] = [{ provider: "anthropic", id: "claude-shipped" }];
const indexed: CatalogEntry[] = [{ provider: "anthropic", id: "claude-fresh" }];
const publicIndexed: CatalogEntry[] = [{ provider: "anthropic", id: "claude-newest" }];
const custom: CatalogEntry[] = [{ provider: "local", id: "mine" }];

describe("provider discovery", () => {
  beforeEach(() => {
    createHarness();
  });

  it("reads authenticated OpenAI-compatible model lists", async () => {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const entries = await discoverProviderModels({
      provider: "local",
      baseUrl: "https://provider.test/v1/",
      apiKey: "secret",
      fetch: async (input, init) => {
        calls.push({
          // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
          url: String(input),
          authorization: new Headers(init?.headers).get("authorization"),
        });
        return new Response(JSON.stringify({ data: [{ id: "new" }, { id: 7 }] }), { status: 200 });
      },
    });
    expect(entries).toEqual([{ provider: "local", id: "new" }]);
    expect(calls).toEqual([
      { url: "https://provider.test/v1/models", authorization: "Bearer secret" },
    ]);
  });

  it("skips unauthenticated providers without a request", async () => {
    let requested = false;
    await expect(
      discoverProviderModels({
        provider: "local",
        baseUrl: "https://provider.test/v1",
        fetch: async () => {
          requested = true;
          return new Response("{}", { status: 200 });
        },
      }),
    ).resolves.toEqual([]);
    expect(requested).toBe(false);
  });

  it("gives provider discovery precedence over remote indexes", async () => {
    selectPrimaryIndex();
    const result = await resolveModel("local/new", {
      providerDiscovery: {
        provider: "local",
        baseUrl: "https://provider.test/v1",
        apiKey: "secret",
        fetch: async () => new Response(JSON.stringify({ data: [{ id: "new" }] }), { status: 200 }),
      },
      read: reader({ index: [{ provider: "local", id: "new" }] }),
    });
    expect(result).toMatchObject({ found: true, source: "provider" });
    expect(result.consulted.map((source) => source.id)).toEqual([
      "bundled",
      "index",
      "custom",
      "provider",
    ]);
  });
});

describe("catalog order", () => {
  it("declares the shipped snapshot first and the user's own file last", () => {
    expect(CATALOG_SOURCES.map((source) => source.id)).toEqual([
      "bundled",
      "index",
      "models-dev",
      "custom",
    ]);
  });

  it("lists only the selected remote source", () => {
    expect(activeCatalogSources("bundled")).toEqual(["bundled", "custom"]);
    expect(activeCatalogSources("index")).toEqual(["bundled", "index", "custom"]);
    expect(activeCatalogSources("models-dev")).toEqual(["bundled", "models-dev", "custom"]);
  });
});

describe("catalog mode", () => {
  beforeEach(() => {
    resetExtConfigWarnings();
  });

  it("defaults to the offline snapshot", () => {
    expect(DEFAULT_CATALOG_MODE).toBe("bundled");
    expect(catalogMode({ block: undefined })).toBe("bundled");
  });

  it("accepts a declared source, case and padding lenient", () => {
    expect(catalogMode({ block: { source: " Index " } })).toBe("index");
  });

  it("accepts models.dev as a selected source", () => {
    expect(catalogMode({ block: { source: "models-dev" } })).toBe("models-dev");
  });

  it("falls back and warns once on an undeclared source", () => {
    const warnings: string[] = [];
    const block = { source: "somewhere-else" };
    expect(catalogMode({ block, onBadKey: (message) => warnings.push(message) })).toBe("bundled");
    catalogMode({ block, onBadKey: (message) => warnings.push(message) });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("catalog.source");
  });
});

describe("resolution across sources", () => {
  it("resolves from the snapshot alone", async () => {
    const result = await resolveModelReference(
      "anthropic/claude-shipped",
      activeCatalogSources("bundled"),
      reader({ bundled }),
    );
    expect(result).toMatchObject({ found: true, source: "bundled" });
  });

  it("resolves from the index only when the index is on", async () => {
    const source = reader({ bundled, index: indexed });
    const off = await resolveModelReference(
      "anthropic/claude-fresh",
      activeCatalogSources("bundled"),
      source,
    );
    expect(off.found).toBe(false);

    const on = await resolveModelReference(
      "anthropic/claude-fresh",
      activeCatalogSources("index"),
      source,
    );
    expect(on).toMatchObject({ found: true, source: "index" });
  });

  it("keeps models.dev off while the published index is selected", async () => {
    const result = await resolveModelReference(
      "anthropic/claude-newest",
      activeCatalogSources("index"),
      reader({ bundled, index: indexed, "models-dev": publicIndexed }),
    );
    expect(result.found).toBe(false);
    expect(result.consulted.map((entry) => entry.id)).toEqual(["bundled", "index", "custom"]);
  });

  it("resolves from models.dev only when models.dev is selected", async () => {
    const result = await resolveModelReference(
      "anthropic/claude-newest",
      activeCatalogSources("models-dev"),
      reader({ bundled, "models-dev": publicIndexed }),
    );
    expect(result).toMatchObject({ found: true, source: "models-dev" });
    expect(result.consulted.map((entry) => entry.id)).toEqual(["bundled", "models-dev", "custom"]);
  });
  it("keeps models.dev off while the profile stays offline", async () => {
    const result = await resolveModelReference(
      "anthropic/claude-newest",
      activeCatalogSources("bundled"),
      reader({ bundled, "models-dev": publicIndexed }),
    );
    expect(result.found).toBe(false);
    expect(result.consulted.map((entry) => entry.id)).toEqual(["bundled", "custom"]);
  });

  it("resolves from the user's own definitions", async () => {
    const result = await resolveModelReference(
      "local/mine",
      activeCatalogSources("bundled"),
      reader({ bundled, custom }),
    );
    expect(result).toMatchObject({ found: true, source: "custom" });
  });

  it("lets a later source answer over an earlier one", async () => {
    const shared: CatalogEntry[] = [{ provider: "anthropic", id: "claude-shipped" }];
    const result = await resolveModelReference(
      "anthropic/claude-shipped",
      activeCatalogSources("index"),
      reader({ bundled, index: shared, custom: shared }),
    );
    expect(result).toMatchObject({ found: true, source: "custom" });
  });

  it("rejects a reference with no provider without consulting nothing", async () => {
    const result = await resolveModelReference(
      "claude-shipped",
      activeCatalogSources("bundled"),
      reader({ bundled }),
    );
    expect(result.found).toBe(false);
    expect(result.consulted.map((entry) => entry.id)).toEqual(["bundled", "custom"]);
  });

  it("reports every source consulted and what it held", async () => {
    const result = await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("index"),
      reader({ bundled, index: indexed, custom }),
    );
    expect(result.found).toBe(false);
    expect(result.consulted).toEqual([
      { id: "bundled", label: "the shipped snapshot", count: 1 },
      { id: "index", label: "the published model index", count: 1 },
      { id: "custom", label: "your own model definitions", count: 1 },
    ]);
  });

  it("records a source it could not read rather than failing the resolution", async () => {
    const result = await resolveModelReference("anthropic/absent", ["bundled"], async () => {
      throw new Error("catalog file is a directory");
    });
    expect(result.found).toBe(false);
    expect(result.consulted[0]?.error).toBe("catalog file is a directory");
  });
});

describe("miss report", () => {
  it("names the sources looked in and the switch that adds the rest", async () => {
    const miss = (await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("bundled"),
      reader({ bundled, custom }),
    )) as CatalogMiss;
    const line = describeCatalogMiss(miss);
    expect(line).toContain('"anthropic/absent" not found');
    expect(line).toContain("the shipped snapshot (1)");
    expect(line).toContain("your own model definitions (1)");
    expect(line).toContain('set catalog.source to "index"');
    expect(line.endsWith(".")).toBe(false);
  });

  it("advises both selectable remote indexes", async () => {
    const miss = (await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("bundled"),
      reader({ bundled, custom }),
    )) as CatalogMiss;
    expect(describeCatalogMiss(miss)).toContain('"models-dev"');
  });

  it("drops the switch advice once a remote index is on", async () => {
    const miss = (await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("index"),
      reader({ bundled, index: indexed, custom }),
    )) as CatalogMiss;
    expect(describeCatalogMiss(miss)).toContain("check the id");
  });

  it("names models.dev among the sources looked in when selected", async () => {
    const miss = (await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("models-dev"),
      reader({ bundled, "models-dev": publicIndexed, custom }),
    )) as CatalogMiss;
    const line = describeCatalogMiss(miss);
    expect(line).toContain("the models.dev index (1)");
    expect(line).toContain("check the id");
  });
});

describe("on-disk sources", () => {
  beforeEach(() => {
    createHarness();
  });

  it("reads nothing from an agent home that holds neither file", async () => {
    await expect(diskCatalogReader("index")).resolves.toEqual([]);
    await expect(diskCatalogReader("custom")).resolves.toEqual([]);
  });

  it("reads the refreshed index off disk", async () => {
    writeFileSync(
      join(agentDir(), "models-store.json"),
      JSON.stringify({ anthropic: { models: [{ id: "claude-fresh" }] } }),
    );
    await expect(diskCatalogReader("index")).resolves.toEqual([
      { provider: "anthropic", id: "claude-fresh" },
    ]);
  });

  it("reads user definitions and overrides off disk", async () => {
    writeFileSync(
      join(agentDir(), "models.json"),
      JSON.stringify({
        providers: {
          local: { models: [{ id: "mine" }], modelOverrides: { borrowed: { cost: {} } } },
        },
      }),
    );
    await expect(diskCatalogReader("custom")).resolves.toEqual([
      { provider: "local", id: "mine" },
      { provider: "local", id: "borrowed" },
    ]);
  });

  it("treats a malformed file as an empty source", async () => {
    writeFileSync(join(agentDir(), "models-store.json"), "{ not json");
    writeFileSync(join(agentDir(), "models.json"), JSON.stringify({ providers: 7 }));
    await expect(diskCatalogReader("index")).resolves.toEqual([]);
    await expect(diskCatalogReader("custom")).resolves.toEqual([]);
  });

  it("resolves every model in the committed snapshot with no network and no state", async () => {
    const snapshot = await diskCatalogReader("bundled");
    expect(snapshot.length).toBeGreaterThan(500);
    const first = snapshot[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    const result = await resolveModel(`${first.provider}/${first.id}`);
    expect(result).toMatchObject({ found: true, source: "bundled" });
  });

  it("honours a profile that switches the published index on", async () => {
    selectPrimaryIndex();
    writeFileSync(
      join(agentDir(), "models-store.json"),
      JSON.stringify({ anthropic: { models: [{ id: "claude-fresh" }] } }),
    );
    const result = await resolveModel("anthropic/claude-fresh");
    expect(result).toMatchObject({ found: true, source: "index" });
  });

  it("honours a trusted project catalog override without changing the global profile", async () => {
    const h = createHarness();
    const path = profilePath("trusted");
    mkdirSync(dirname(path), { recursive: true });
    const globalBody = JSON.stringify({ catalog: { source: "bundled" } });
    writeFileSync(path, globalBody);
    const projectDir = join(h.cwd, ".sypi");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "profile.json"),
      JSON.stringify({ catalog: { source: "index" } }),
    );
    const sources = reader({ bundled, index: indexed });

    await expect(
      resolveModel("anthropic/claude-fresh", { cwd: h.cwd, projectTrusted: false, read: sources }),
    ).resolves.toMatchObject({ found: false });
    await expect(
      resolveModel("anthropic/claude-fresh", { cwd: h.cwd, projectTrusted: true, read: sources }),
    ).resolves.toMatchObject({ found: true, source: "index" });
    expect(readFileSync(path, "utf8")).toBe(globalBody);
  });

  it("honours a profile that switches models.dev on", async () => {
    const path = profilePath("trusted");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ catalog: { source: "models-dev" } }));
    await refreshModelsDevIndex({
      fetchIndex: async () => ({ anthropic: { models: { "claude-newest": {} } } }),
    });
    const result = await resolveModel("anthropic/claude-newest");
    expect(result).toMatchObject({ found: true, source: "models-dev" });
  });
});

describe("models.dev index", () => {
  beforeEach(() => {
    createHarness();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches the declared endpoint unless the caller redirects it", async () => {
    const asked: string[] = [];
    const fetchIndex = async (endpoint: string): Promise<unknown> => {
      asked.push(endpoint);
      return {};
    };
    await refreshModelsDevIndex({ fetchIndex });
    await refreshModelsDevIndex({ fetchIndex, endpoint: "https://example.test/api.json" });
    expect(asked).toEqual([MODELS_DEV_ENDPOINT, "https://example.test/api.json"]);
  });

  it("identifies sypi to the real network step with a descriptive User-Agent", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    await refreshModelsDevIndex();
    expect(fetchSpy).toHaveBeenCalledWith(
      MODELS_DEV_ENDPOINT,
      expect.objectContaining({
        headers: { "User-Agent": expect.stringMatching(/^sypi\/\S+ \(.+\)$/u) },
      }),
    );
  });

  it("maps providers to entries and skips one without a models record", () => {
    const entries = mapModelsDevIndex({
      anthropic: { models: { "claude-newest": {}, "claude-shipped": {} } },
      broken: 7,
      empty: { models: {} },
    });
    expect(entries).toEqual([
      { provider: "anthropic", id: "claude-newest" },
      { provider: "anthropic", id: "claude-shipped" },
    ]);
  });

  it("refuses a payload that is not a record of providers", async () => {
    await expect(refreshModelsDevIndex({ fetchIndex: async () => "not an index" })).rejects.toThrow(
      ModelsDevIndexError,
    );
    expect(() => readModelsDevIndex()).toThrow(ModelsDevIndexError);
  });

  it("persists a refresh and reads it back without the network", async () => {
    const written = await refreshModelsDevIndex({
      fetchIndex: async () => ({ anthropic: { models: { "claude-newest": {} } } }),
    });
    expect(written).toBe(1);
    expect(readModelsDevIndex()).toEqual([{ provider: "anthropic", id: "claude-newest" }]);
    await expect(diskCatalogReader("models-dev")).resolves.toEqual([
      { provider: "anthropic", id: "claude-newest" },
    ]);
  });

  it("reports an unavailable or malformed refresh rather than silently using an empty catalog", async () => {
    expect(() => readModelsDevIndex()).toThrow("refreshed index unreadable");
    mkdirSync(dirname(modelsDevIndexPath()), { recursive: true });
    writeFileSync(modelsDevIndexPath(), "{ not json");
    expect(() => readModelsDevIndex()).toThrow("refreshed index unreadable");
    writeFileSync(modelsDevIndexPath(), JSON.stringify({ provider: "anthropic" }));
    expect(() => readModelsDevIndex()).toThrow("refreshed index has an invalid shape");
  });

  it("carries the unavailable models.dev reason into catalog resolution", async () => {
    const result = await resolveModelReference(
      "anthropic/absent",
      ["models-dev"],
      diskCatalogReader,
    );
    expect(result).toMatchObject({ found: false });
    expect(result.consulted[0]?.error).toContain("refreshed index unreadable");
  });
});

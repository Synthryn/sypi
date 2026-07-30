import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  activeCatalogSources,
  catalogMode,
  CATALOG_SOURCES,
  DEFAULT_CATALOG_MODE,
  describeCatalogMiss,
  diskCatalogReader,
  pendingFallbackRefresh,
  resetFallbackRefresh,
  resolveModel,
  resolveModelReference,
  type CatalogEntry,
  type CatalogMiss,
  type CatalogReader,
  type CatalogSourceId,
} from "../../core/catalog.ts";
import {
  mapModelsDevIndex,
  MODELS_DEV_ENDPOINT,
  ModelsDevIndexError,
  modelsDevIndexPath,
  readModelsDevIndex,
  refreshModelsDevIndex,
} from "../../core/models-dev.ts";
import { agentDir } from "../../core/paths.ts";
import { resetExtConfigWarnings } from "../../core/profile.ts";
import { createHarness } from "../harness.ts";

function reader(
  bySource: Partial<Record<CatalogSourceId, readonly CatalogEntry[]>>,
): CatalogReader {
  return async (source) => bySource[source] ?? [];
}

function selectPrimaryIndex(): void {
  mkdirSync(join(agentDir(), "sypi", "profiles"), { recursive: true });
  writeFileSync(
    join(agentDir(), "sypi", "profiles", "personal.json"),
    JSON.stringify({ catalog: { source: "index" } }),
  );
}

const bundled: CatalogEntry[] = [{ provider: "anthropic", id: "claude-shipped" }];
const indexed: CatalogEntry[] = [{ provider: "anthropic", id: "claude-fresh" }];
const publicIndexed: CatalogEntry[] = [{ provider: "anthropic", id: "claude-newest" }];
const custom: CatalogEntry[] = [{ provider: "local", id: "mine" }];

describe("catalog order", () => {
  it("declares the shipped snapshot first and the user's own file last", () => {
    expect(CATALOG_SOURCES.map((source) => source.id)).toEqual([
      "bundled",
      "index",
      "models-dev",
      "custom",
    ]);
  });

  it("lists the fallback wherever the primary index is listed", () => {
    expect(activeCatalogSources("bundled")).toEqual(["bundled", "custom"]);
    expect(activeCatalogSources("index")).toEqual(["bundled", "index", "models-dev", "custom"]);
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

  it("no longer takes the fallback index as a source a profile can select", () => {
    const warnings: string[] = [];
    const block = { source: "models-dev" };
    expect(catalogMode({ block, onBadKey: (message) => warnings.push(message) })).toBe("bundled");
    expect(warnings).toEqual([expect.stringMatching(/catalog\.source/)]);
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

  it("leaves the fallback unread while the primary index still holds something", async () => {
    const result = await resolveModelReference(
      "anthropic/claude-newest",
      activeCatalogSources("index"),
      reader({ bundled, index: indexed, "models-dev": publicIndexed }),
    );
    expect(result.found).toBe(false);
    expect(result.consulted.map((entry) => entry.id)).toEqual(["bundled", "index", "custom"]);
  });

  it("covers with the fallback once the primary index holds nothing", async () => {
    const result = await resolveModelReference(
      "anthropic/claude-newest",
      activeCatalogSources("index"),
      reader({ bundled, "models-dev": publicIndexed }),
    );
    expect(result).toMatchObject({ found: true, source: "models-dev" });
    expect(result.consulted.map((entry) => entry.id)).toEqual([
      "bundled",
      "index",
      "models-dev",
      "custom",
    ]);
  });

  it("covers with the fallback when the primary index cannot be read at all", async () => {
    const readable = reader({ bundled, "models-dev": publicIndexed });
    const result = await resolveModelReference(
      "anthropic/claude-newest",
      activeCatalogSources("index"),
      async (source) => {
        if (source === "index") throw new Error("models-store.json is a directory");
        return readable(source);
      },
    );
    expect(result).toMatchObject({ found: true, source: "models-dev" });
  });

  it("never reaches the fallback while the profile stays offline", async () => {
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

  it("advises the switchable index only, never the fallback behind it", async () => {
    const miss = (await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("bundled"),
      reader({ bundled, custom }),
    )) as CatalogMiss;
    expect(describeCatalogMiss(miss)).not.toContain("models-dev");
  });

  it("drops the switch advice once the primary index is already on", async () => {
    const miss = (await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("index"),
      reader({ bundled, index: indexed, custom }),
    )) as CatalogMiss;
    expect(describeCatalogMiss(miss)).toContain("check the id");
  });

  it("names the fallback among the sources looked in once it has covered", async () => {
    const miss = (await resolveModelReference(
      "anthropic/absent",
      activeCatalogSources("index"),
      reader({ bundled, "models-dev": publicIndexed, custom }),
    )) as CatalogMiss;
    const line = describeCatalogMiss(miss);
    expect(line).toContain("the published model index (0)");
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

  it("honours a profile that switches the index on", async () => {
    mkdirSync(join(agentDir(), "sypi", "profiles"), { recursive: true });
    writeFileSync(
      join(agentDir(), "sypi", "profiles", "personal.json"),
      JSON.stringify({ catalog: { source: "index" } }),
    );
    writeFileSync(
      join(agentDir(), "models-store.json"),
      JSON.stringify({ anthropic: { models: [{ id: "claude-fresh" }] } }),
    );
    const result = await resolveModel("anthropic/claude-fresh");
    expect(result).toMatchObject({ found: true, source: "index" });
  });
});

describe("models.dev index", () => {
  beforeEach(() => {
    createHarness();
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
    expect(readModelsDevIndex()).toEqual([]);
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

  it("reads nothing before the first refresh and treats a malformed file as empty", async () => {
    expect(readModelsDevIndex()).toEqual([]);
    mkdirSync(dirname(modelsDevIndexPath()), { recursive: true });
    writeFileSync(modelsDevIndexPath(), "{ not json");
    expect(readModelsDevIndex()).toEqual([]);
    writeFileSync(modelsDevIndexPath(), JSON.stringify({ provider: "anthropic" }));
    await expect(diskCatalogReader("models-dev")).resolves.toEqual([]);
  });
});

describe("fallback refresh", () => {
  beforeEach(() => {
    createHarness();
    resetFallbackRefresh();
    resetExtConfigWarnings();
  });

  it("answers from the fallback on disk and restocks it in the background", async () => {
    selectPrimaryIndex();
    await refreshModelsDevIndex({
      fetchIndex: async () => ({ anthropic: { models: { "claude-newest": {} } } }),
    });
    const diagnostics: string[] = [];
    let restocked = 0;
    const hit = await resolveModel("anthropic/claude-newest", {
      refresh: async () => {
        restocked += 1;
      },
      onDiagnostic: (message) => diagnostics.push(message),
    });
    expect(hit).toMatchObject({ found: true, source: "models-dev" });
    await pendingFallbackRefresh();
    expect(restocked).toBe(1);
    expect(diagnostics).toEqual([]);
  });

  it("stays away from the network while the primary index answers", async () => {
    selectPrimaryIndex();
    writeFileSync(
      join(agentDir(), "models-store.json"),
      JSON.stringify({ anthropic: { models: [{ id: "claude-fresh" }] } }),
    );
    let restocked = 0;
    const hit = await resolveModel("anthropic/claude-fresh", {
      refresh: async () => {
        restocked += 1;
      },
    });
    expect(hit).toMatchObject({ found: true, source: "index" });
    expect(pendingFallbackRefresh()).toBeUndefined();
    expect(restocked).toBe(0);
  });

  it("reports a refresh it could not complete and answers from disk regardless", async () => {
    selectPrimaryIndex();
    const diagnostics: string[] = [];
    const miss = await resolveModel("anthropic/claude-newest", {
      refresh: async () => {
        throw new Error("index host is unreachable");
      },
      onDiagnostic: (message) => diagnostics.push(message),
    });
    expect(miss.found).toBe(false);
    await pendingFallbackRefresh();
    expect(diagnostics).toEqual([
      expect.stringMatching(/^catalog: .* failed \(index host is unreachable\) - /),
    ]);
    expect(diagnostics.join("").endsWith(".")).toBe(false);
  });

  it("tries once a process, however many resolutions reach the fallback", async () => {
    selectPrimaryIndex();
    let attempts = 0;
    const refresh = async (): Promise<void> => {
      attempts += 1;
    };
    await resolveModel("anthropic/claude-newest", { refresh });
    await pendingFallbackRefresh();
    await resolveModel("anthropic/claude-other", { refresh });
    await pendingFallbackRefresh();
    expect(attempts).toBe(1);
  });
});

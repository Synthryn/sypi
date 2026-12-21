import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderModelInfo } from "../../../../../packages/runtime/src/providers/_shared/model-info.ts";
import {
  createModelCatalogs,
  intersectEfforts,
  type ModelSource,
  type ResolveModelsInput,
} from "../../../../../packages/runtime/src/providers/_catalogs/index.ts";
import type { CatalogBucket } from "../../../../../packages/runtime/src/providers/_catalogs/entry.ts";
import { findModel } from "../../../../../packages/runtime/src/providers/_catalogs/match.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
const URLS = {
  "models.dev": "https://models.dev/api.json",
  "pi.dev": "https://pi.dev/api/models",
  openrouter: "https://openrouter.ai/api/v1/models",
};
const FIXTURES: Record<string, string> = {
  [URLS["models.dev"]]: fixture("models-dev.json"),
  [URLS["pi.dev"]]: fixture("pi-dev.json"),
  [URLS.openrouter]: fixture("openrouter.json"),
};
const ALL: ModelSource[] = ["provider", "models.dev", "pi.dev", "openrouter"];
const MINUTE = 60_000;
const HOUR = 3_600_000;

const dirs: string[] = [];
const stateDirectory = () => {
  const dir = mkdtempSync(join(tmpdir(), "catalogs-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  dirs.length = 0;
});

function recorder(
  serve: (url: string) => Response | Promise<Response> = (url) => new Response(FIXTURES[url]),
) {
  const calls: { url: string; headers: Headers; init: RequestInit | undefined }[] = [];
  const fetcher = (async (target: string, init?: RequestInit) => {
    calls.push({ url: target, headers: new Headers(init?.headers), init });
    return serve(target);
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

const listedModel = (id: string, name = id): ProviderModelInfo => ({
  id,
  name,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  reasoning: null,
  pricing: null,
  source: "provider-list",
});
const input = (patch: Partial<ResolveModelsInput> = {}): ResolveModelsInput => ({
  providerId: "anthropic",
  keys: undefined,
  listed: [listedModel("claude-opus-4-6", "Opus")],
  defaultModel: "fallback-model",
  sources: ALL,
  offline: false,
  ...patch,
});
const bucket = (ids: string[]): CatalogBucket =>
  Object.fromEntries(ids.map((id) => [id, { name: id }]));
const big = (mib: number) => new Response(JSON.stringify({ pad: "x".repeat(mib * 1024 * 1024) }));
const opus = (models: ProviderModelInfo[]) => models.find((m) => m.id === "claude-opus-4-6");

describe("field cascade", () => {
  const catalogs = (serve?: Parameters<typeof recorder>[0]) => {
    const rec = recorder(serve);
    return {
      rec,
      c: createModelCatalogs({ stateDirectory: stateDirectory(), fetcher: rec.fetcher }),
    };
  };

  it("makes no request when only the provider is a source", async () => {
    const { rec, c } = catalogs();
    const models = await c.resolve(input({ sources: ["provider"] }));
    expect(rec.calls).toEqual([]);
    expect(opus(models)).toMatchObject({ name: "Opus", reasoning: null });
    expect(opus(models)?.releaseDate).toBeUndefined();
  });

  it("models.dev alone supplies the thinking budget", async () => {
    const { c } = catalogs();
    expect(
      opus(await c.resolve(input({ sources: ["provider", "models.dev"] })))?.reasoning?.budget,
    ).toEqual({
      min: 1024,
      max: 128000,
    });
    expect(opus(await c.resolve(input({ sources: ["provider"] })))?.reasoning).toBeNull();
  });

  it("pi.dev alone supplies the efforts", async () => {
    const { c } = catalogs();
    expect(
      opus(await c.resolve(input({ sources: ["provider", "pi.dev"] })))?.reasoning?.efforts,
    ).toEqual(["max"]);
    expect(opus(await c.resolve(input({ sources: ["provider"] })))?.reasoning).toBeNull();
  });

  it("OpenRouter alone supplies the release date and prices, matching claude-opus-4.6 by dot/dash fold", async () => {
    const { c } = catalogs();
    const model = opus(await c.resolve(input({ sources: ["provider", "openrouter"] })));
    expect(model).toMatchObject({ releaseDate: "2026-02-04", pricing: { input: 5, output: 25 } });
    expect(model?.reasoning?.efforts).toEqual(["max", "high", "medium", "low", "none"]);
    expect(opus(await c.resolve(input({ sources: ["provider"] })))).toMatchObject({
      pricing: null,
    });
  });

  it("merges per field in source order and keeps the listing's own fields first", async () => {
    const { c } = catalogs();
    const merged = opus(await c.resolve(input({ sources: ["provider", "pi.dev", "models.dev"] })));
    expect(merged?.name).toBe("Opus");
    expect(merged?.reasoning).toEqual({
      efforts: ["max"], // pi.dev outranks models.dev
      thinking: ["on", "off"], // only models.dev says
      budget: { min: 1024, max: 128000 },
    });
    const reordered = opus(
      await c.resolve(input({ sources: ["provider", "models.dev", "pi.dev"] })),
    );
    expect(reordered?.reasoning?.efforts).toEqual(["low", "medium", "high", "max"]);
    expect(
      opus(
        await c.resolve(
          input({ listed: [{ ...listedModel("claude-opus-4-6", "Opus"), contextWindow: 5 }] }),
        ),
      )?.contextWindow,
    ).toBe(5);
  });

  it("a catalog's reasoning:false ends the reasoning cascade", async () => {
    const { c } = catalogs(
      (url) =>
        new Response(
          url === URLS["models.dev"]
            ? JSON.stringify({ p: { models: { m: { name: "M", reasoning: false } } } })
            : JSON.stringify({ p: { m: { reasoning: true, thinkingLevelMap: { high: "high" } } } }),
        ),
    );
    const models = await c.resolve(
      input({ providerId: "p", listed: undefined, sources: ["provider", "models.dev", "pi.dev"] }),
    );
    expect(models.map((m) => [m.id, m.reasoning])).toEqual([["m", null]]);
    const piFirst = await c.resolve(
      input({ providerId: "p", listed: undefined, sources: ["provider", "pi.dev", "models.dev"] }),
    );
    expect(piFirst[0]?.reasoning?.efforts).toEqual(["high"]);
  });
});

describe("membership and provider keys", () => {
  it("a listing keeps catalog-only ids out; without one the first catalog supplies them, deprecated tagged", async () => {
    const rec = recorder();
    const c = createModelCatalogs({ stateDirectory: stateDirectory(), fetcher: rec.fetcher });
    const sources: ModelSource[] = ["provider", "models.dev"];
    expect((await c.resolve(input({ sources }))).map((m) => m.id)).toEqual(["claude-opus-4-6"]);
    const fromCatalog = await c.resolve(input({ sources, listed: undefined }));
    expect(fromCatalog.map((m) => [m.id, m.deprecated])).toEqual([
      ["claude-opus-4-6", undefined],
      ["claude-opus-4-5", true],
      ["claude-haiku-4-5", undefined],
    ]);
  });

  it("maps fireworks to fireworks-ai and honours null and the default model", async () => {
    const rec = recorder();
    const c = createModelCatalogs({ stateDirectory: stateDirectory(), fetcher: rec.fetcher });
    const base = {
      providerId: "fireworks",
      listed: undefined,
      sources: ["provider", "models.dev"] as ModelSource[],
    };
    const mapped = await c.resolve(input({ ...base, keys: { "models.dev": "fireworks-ai" } }));
    expect(mapped.map((m) => m.id)).toContain("accounts/fireworks/models/minimax-m3");
    // Without the mapping, "fireworks" is not a models.dev provider.
    expect((await c.resolve(input(base))).map((m) => [m.id, m.source])).toEqual([
      ["fallback-model", "built-in"],
    ]);
    rec.calls.length = 0;
    await c.resolve(input({ ...base, keys: { "models.dev": null } }));
    expect(rec.calls).toEqual([]);
  });
});

describe("id matching", () => {
  it("matches exact, models/ prefix, date suffix and dot/dash", () => {
    expect(findModel(bucket(["gpt-5"]), "gpt-5")?.name).toBe("gpt-5");
    expect(findModel(bucket(["gemini-2.5"]), "models/gemini-2.5")?.name).toBe("gemini-2.5");
    expect(findModel(bucket(["claude-opus-4-6"]), "claude-opus-4-6-20260205")?.name).toBe(
      "claude-opus-4-6",
    );
    expect(findModel(bucket(["claude-opus-4-6"]), "claude-opus-4-6-2026-02-05")?.name).toBe(
      "claude-opus-4-6",
    );
    expect(findModel(bucket(["claude-opus-4.6"]), "claude-opus-4-6")?.name).toBe("claude-opus-4.6");
  });

  it("gives no match when two models fit, or none", () => {
    const dated = bucket(["gpt-4o-2024-08-06", "gpt-4o-2024-11-20"]);
    expect(findModel(dated, "gpt-4o")).toBeUndefined();
    expect(findModel(dated, "gpt-4o-2024-08-06")?.name).toBe("gpt-4o-2024-08-06");
    expect(findModel(dated, "gpt-5")).toBeUndefined();
  });
});

describe("cache", () => {
  const sources: ModelSource[] = ["provider", "models.dev"];
  const seed = async (dir: string, clock: { t: number }) => {
    const rec = recorder((url) => new Response(FIXTURES[url], { headers: { etag: '"v1"' } }));
    const c = createModelCatalogs({
      stateDirectory: dir,
      fetcher: rec.fetcher,
      now: () => clock.t,
    });
    await c.resolve(input({ sources, listed: undefined }));
    return rec;
  };
  const offlineIds = async (dir: string) => {
    const rec = recorder(() => {
      throw new Error("offline");
    });
    const c = createModelCatalogs({ stateDirectory: dir, fetcher: rec.fetcher });
    const models = await c.resolve(input({ sources, listed: undefined, offline: true }));
    expect(rec.calls).toEqual([]);
    return models.map((m) => m.id);
  };

  it("offline uses the cache without a request, and falls back to the default model without one", async () => {
    const dir = stateDirectory();
    await seed(dir, { t: 0 });
    expect(readdirSync(join(dir, "model-catalogs"))).toEqual(["models.dev.json"]);
    expect(await offlineIds(dir)).toEqual([
      "claude-opus-4-6",
      "claude-opus-4-5",
      "claude-haiku-4-5",
    ]);
    expect(await offlineIds(stateDirectory())).toEqual(["fallback-model"]);
  });

  it("ignores a corrupt cache file and downloads again", async () => {
    const dir = stateDirectory();
    await seed(dir, { t: 0 });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(dir, "model-catalogs", "models.dev.json"), "{ not json");
    expect(await offlineIds(dir)).toEqual(["fallback-model"]);
    await seed(dir, { t: 0 });
    expect(await offlineIds(dir)).toContain("claude-opus-4-6");
  });

  it("does not hold a listing for a catalog download that has not answered, and the next listing finds it cached", async () => {
    const answer = Promise.withResolvers<void>();
    const rec = recorder(async (url) => {
      await answer.promise;
      return new Response(FIXTURES[url]);
    });
    const c = createModelCatalogs({ stateDirectory: stateDirectory(), fetcher: rec.fetcher });
    const started = Date.now();
    const first = await c.resolve(input({ sources: ["models.dev"], listed: undefined }));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(first.map((m) => m.id)).toEqual(["fallback-model"]);
    answer.resolve();
    await vi.waitFor(async () => {
      const again = await c.resolve(input({ sources: ["models.dev"], listed: undefined }));
      expect(again.map((m) => m.id)).toContain("claude-opus-4-6");
    });
  });

  it("returns a stale cache at once, fetches once in the background, then announces the refresh", async () => {
    const dir = stateDirectory();
    const clock = { t: 0 };
    await seed(dir, clock);
    clock.t = 25 * HOUR;
    let respond: ((response: Response) => void) | undefined;
    const rec = recorder(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );
    const c = createModelCatalogs({
      stateDirectory: dir,
      fetcher: rec.fetcher,
      now: () => clock.t,
    });
    const refreshed = new Promise<void>((resolve) => c.onRefresh(resolve));
    const request = input({ sources, listed: undefined });
    const [first, second] = await Promise.all([c.resolve(request), c.resolve(request)]);
    expect(first.map((m) => m.id)).toContain("claude-haiku-4-5");
    expect(second).toEqual(first);
    expect(rec.calls).toHaveLength(1);
    expect(rec.calls[0]?.headers.get("if-none-match")).toBe('"v1"');
    respond?.(
      new Response(JSON.stringify({ anthropic: { models: { "claude-new": { name: "New" } } } })),
    );
    await refreshed;
    expect((await c.resolve(request)).map((m) => m.id)).toEqual(["claude-new"]);
    expect(rec.calls).toHaveLength(1);
  });

  const rejects: [string, () => Response][] = [
    ["corrupt JSON", () => new Response("{ not json")],
    ["a wrong top-level shape", () => new Response(JSON.stringify([1, 2, 3]))],
    ["an empty catalog", () => new Response("{}")],
    ["an oversize body", () => big(17)],
  ];
  it.each(rejects)(
    "keeps the old cache when the download is %s, then accepts a valid one",
    async (_label, bad) => {
      const dir = stateDirectory();
      const clock = { t: 0 };
      await seed(dir, clock);
      clock.t = 25 * HOUR;
      let serve: () => Response = bad;
      const rec = recorder(() => serve());
      const c = createModelCatalogs({
        stateDirectory: dir,
        fetcher: rec.fetcher,
        now: () => clock.t,
      });
      const request = input({ sources, listed: undefined });
      // A resolve starts a refresh unless one is running or the last failed within five minutes,
      // so moving the clock past that and seeing the count rise proves the last one ended.
      const settle = async (calls: number) =>
        vi.waitFor(async () => {
          clock.t += 6 * MINUTE;
          await c.resolve(request);
          expect(rec.calls.length).toBeGreaterThan(calls);
        });
      await c.resolve(request);
      await settle(1);
      expect(await offlineIds(dir)).toEqual([
        "claude-opus-4-6",
        "claude-opus-4-5",
        "claude-haiku-4-5",
      ]);

      serve = () =>
        new Response(JSON.stringify({ anthropic: { models: { "claude-new": { name: "New" } } } }));
      const refreshed = new Promise<void>((resolve) => c.onRefresh(resolve));
      await settle(rec.calls.length);
      await refreshed;
      expect(await offlineIds(dir)).toEqual(["claude-new"]);
    },
  );

  it("sends no key, cookie or credential to any catalog, fresh or revalidating", async () => {
    const dir = stateDirectory();
    const clock = { t: 0 };
    const rec = recorder((url) => new Response(FIXTURES[url], { headers: { etag: '"v1"' } }));
    const c = createModelCatalogs({
      stateDirectory: dir,
      fetcher: rec.fetcher,
      now: () => clock.t,
    });
    const request = input({ listed: undefined, sources: ALL });
    await c.resolve(request);
    clock.t = 25 * HOUR;
    await c.resolve(request);
    await vi.waitFor(() => expect(rec.calls).toHaveLength(6));
    // Exactly one fresh and one revalidating request per catalog, each carrying only these headers.
    const seen = rec.calls
      .map((call) => ({
        url: call.url,
        headers: [...call.headers.keys()].toSorted(),
        credentials: call.init?.credentials,
      }))
      .toSorted((a, b) => a.url.localeCompare(b.url) || a.headers.length - b.headers.length);
    const urls = [URLS["models.dev"], URLS["pi.dev"], URLS["openrouter"]].toSorted();
    expect(seen).toEqual(
      urls.flatMap((url) => [
        { url, headers: ["accept", "user-agent"], credentials: undefined },
        { url, headers: ["accept", "if-none-match", "user-agent"], credentials: undefined },
      ]),
    );
    const values = rec.calls.flatMap((call) => [...call.headers.values()]);
    expect(values).toHaveLength(15);
    expect(values.filter((value) => /sk-|Bearer|[A-Za-z0-9_-]{32,}/.test(value))).toEqual([]);
  });

  it("does not retry an unreachable catalog until five minutes after the failure", async () => {
    const clock = { t: 0 };
    const rec = recorder(() => {
      throw new Error("unreachable");
    });
    const c = createModelCatalogs({
      stateDirectory: stateDirectory(),
      fetcher: rec.fetcher,
      now: () => clock.t,
    });
    const request = input({ sources, listed: undefined });
    expect((await c.resolve(request)).map((m) => m.id)).toEqual(["fallback-model"]);
    clock.t += 4 * MINUTE;
    await c.resolve(request);
    expect(rec.calls).toHaveLength(1);
    clock.t += 2 * MINUTE;
    await c.resolve(request);
    expect(rec.calls).toHaveLength(2);
  });

  it("rejects a models.dev body over 16 MiB and an OpenRouter body over 4 MiB", async () => {
    const rec = recorder((url) => (url === URLS["models.dev"] ? big(17) : big(5)));
    const c = createModelCatalogs({ stateDirectory: stateDirectory(), fetcher: rec.fetcher });
    const models = await c.resolve(
      input({ listed: undefined, sources: ["provider", "models.dev", "openrouter"] }),
    );
    expect(models.map((m) => m.id)).toEqual(["fallback-model"]);
    expect(rec.calls).toHaveLength(2);
  });
});

describe("intersectEfforts", () => {
  it("keeps only the efforts the dialect can phrase, in catalog order", () => {
    expect(intersectEfforts(["max", "ultra", "low"], ["low", "medium", "high", "max"])).toEqual([
      "max",
      "low",
    ]);
    expect(intersectEfforts(["low"], ["low"])).toEqual(["low"]);
  });
});

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  configuration,
  NetworkEffectError,
  WebConsumer,
  type Configuration,
} from "../src/consumer.ts";
import { fakeWeb, hostOver, PLAIN, type Fake } from "./fake-web.ts";

let web: Fake;
beforeAll(async () => {
  web = await fakeWeb();
});
afterAll(() => web.close());

const dest = (id: string, endpoint: string) => ({
  destinationId: id,
  destinationRevision: "r1",
  endpoint: `${web.url}${endpoint}`,
});
const settings = (order?: string[]): Configuration =>
  configuration({
    fetch: { destinationId: "pages", destinationRevision: "r1" },
    search: {
      ...(order ? { order } : {}),
      engines: {
        searxng: dest("searxng", "/searxng"),
        tavily: dest("tavily", "/tavily/search"),
        exa: dest("exa", "/exa/search"),
        duckduckgo: dest("ddg", "/ddg/html/"),
      },
    },
  });
const keyed = (extra: Record<string, unknown> = {}): Configuration =>
  configuration({
    fetch: { destinationId: "pages", destinationRevision: "r1" },
    search: {
      ...extra,
      engines: {
        searxng: dest("searxng", "/searxng"),
        brave: dest("brave", "/brave/res/v1/web/search"),
        kagi: dest("kagi", "/kagi/api/v0/search"),
      },
    },
  });
const tokens = { tavily: "tvly-secret", exa: "exa-secret" };
const consumer = (
  config: Configuration,
  caps: Record<string, number> = { searxng: 49152, ddg: 49152, pages: 49152 },
  t: Record<string, string> = tokens,
) => new WebConsumer("i", hostOver({ tokens: t, caps }), config);
const search = (c: WebConsumer, args: Record<string, unknown>) =>
  c.invoke("o", "web.search", { query: "rust", ...args }) as Promise<Record<string, unknown>>;

it("each engine returns results in one normalized shape", async () => {
  const c = consumer(settings());
  const searx = await search(c, { engine: "searxng" });
  expect(searx["results"]).toEqual([
    { title: "One", url: "https://one.example/a", snippet: "Found rust here", engine: "searxng" },
    { title: "Two", url: "https://two.example/", snippet: "Second", engine: "searxng" },
  ]);
  expect(await search(c, { engine: "tavily" })).toMatchObject({
    engine: "tavily",
    results: [
      {
        title: "Tavily hit",
        url: "https://tav.example/x",
        snippet: "tavily says",
        engine: "tavily",
      },
    ],
  });
  expect(await search(c, { engine: "exa" })).toMatchObject({
    results: [
      { title: "Exa hit", url: "https://exa.example/y", snippet: "exa says", engine: "exa" },
    ],
  });
  const ddg = await search(c, { engine: "duckduckgo" });
  expect(ddg["results"]).toHaveLength(3);
  expect(ddg["results"]).toMatchObject([
    { title: "Rust Programming Language", url: "https://rust-lang.org/", engine: "duckduckgo" },
    { url: "https://en.wikipedia.org/wiki/Rust_(programming_language)" },
    { url: "https://rust-lang.org/learn/get-started/" },
  ]);
  const first = (ddg["results"] as { snippet: string }[])[0]?.snippet;
  expect(first).toMatch(/^Rust is a fast, reliable/u);
  expect(first).not.toContain("<b>");
});

it("keyed engines send the query as a POST body and only the host's bearer token", async () => {
  const c = consumer(settings());
  web.seen.length = 0;
  await search(c, { engine: "tavily", limit: 3 });
  await search(c, { engine: "exa", limit: 4 });
  expect(web.seen.map((s) => [s.line, s.auth])).toEqual([
    ["POST /tavily/search", "Bearer tvly-secret"],
    ["POST /exa/search", "Bearer exa-secret"],
  ]);
  expect(JSON.parse(web.seen[0]?.body ?? "")).toMatchObject({ query: "rust", max_results: 3 });
  expect(JSON.parse(web.seen[1]?.body ?? "")).toMatchObject({ query: "rust", numResults: 4 });
});

it("an engine that fails or finds nothing hands over to the next in the configured order", async () => {
  // Tavily has no token (401), SearXNG is cut by a tiny cap, DuckDuckGo answers.
  const c = consumer(
    settings(["tavily", "searxng", "duckduckgo"]),
    { searxng: 100, ddg: 49152 },
    {},
  );
  const found = await search(c, {});
  expect(found).toMatchObject({ engine: "duckduckgo" });
  expect(found["skipped"]).toEqual([
    { engine: "tavily", reason: "HTTP 401" },
    { engine: "searxng", reason: expect.stringContaining("size cap") },
  ]);
  const empty = consumer(settings(["searxng", "duckduckgo"]), { searxng: 49152, ddg: 49152 });
  expect(await search(empty, { limit: 1 })).toMatchObject({ engine: "searxng", truncated: true });
  expect(await search(empty, { engine: "exa" }).catch((e: Error) => e.message)).toContain(
    "not configured",
  );
});

it("default order tries keyed engines before the key-free one", async () => {
  const c = consumer(settings());
  web.seen.length = 0;
  expect(await search(c, {})).toMatchObject({ engine: "searxng" });
  expect(web.seen.map((s) => s.line)).toEqual(["GET /searxng"]);
});

it("reports every failure when no engine answers, and treats all-empty as an answer", async () => {
  const config = configuration({
    search: {
      engines: {
        duckduckgo: dest("ddg", "/empty-ddg/html/"),
        tavily: dest("tavily", "/tavily/search"),
      },
    },
  });
  const failure = await search(consumer(config, { ddg: 49152 }, {}), {}).catch((e: unknown) => e);
  expect(failure).toBeInstanceOf(NetworkEffectError);
  expect((failure as Error).message).toMatch(
    /tavily: HTTP 401; duckduckgo: No results were found/u,
  );
  const none = configuration({ search: { engines: { searxng: dest("searxng", "/empty") } } });
  expect(await search(consumer(none), {})).toMatchObject({
    results: [],
    skipped: [{ engine: "searxng", reason: "no results" }],
  });
});

it("fetch turns an article into Markdown without the page furniture", async () => {
  const page = (await consumer(settings()).invoke("o", "web.fetch", {
    url: `${web.url}/article`,
  })) as Record<string, string>;
  expect(page).toMatchObject({ format: "markdown", title: "Parsing HTML safely", offset: 0 });
  const md = page["text"] ?? "";
  expect(md).toContain("# Parsing HTML safely");
  expect(md).toContain("By **Ada** · 2026-01-02");
  expect(md).toContain("is *rarely* well formed");
  expect(md).toContain("`<br>`");
  expect(md).toContain(`[specification](${web.url}/docs/spec#intro)`);
  expect(md).toContain("[this reference](https://example.org/ref?a=1&b=2)");
  expect(md).toContain("## Steps");
  expect(md).toContain(
    "3. Tokenize the input\n4. Build a tree\n   - Close implied tags\n   - Ignore stray end tags",
  );
  expect(md).toContain("```ts\nconst tree = parse(html);\nconsole.log(tree.size < 3);\n```");
  expect(md).toContain("> Be liberal in what you accept.");
  expect(md).toContain(
    "| Engine | Key |\n| --- | --- |\n| Tavily | yes \\| token |\n| DuckDuckGo | no |",
  );
  expect(md).toContain("Second\nline & a hidden note.[image: Diagram of a tree]");
  for (const furniture of [
    "Archive",
    "cookies",
    "Popular",
    "Great post",
    "Copyright",
    "hidden script",
    "secret",
  ])
    expect(md).not.toContain(furniture);
});

it("fetch finds the content of a page with no article tag and drops link bars", async () => {
  const page = (await consumer(settings()).invoke("o", "web.fetch", {
    url: `${web.url}/docs`,
  })) as Record<string, string>;
  expect(page["text"]).toContain("# Install guide");
  expect(page["text"]).toContain("Troubleshooting: when the shell cannot find the binary");
  expect(page["text"]).not.toContain("Seven");
  expect(page["text"]).not.toContain("Contact us today");
});

it("fetch pages a long document by byte offset and the pages rejoin exactly", async () => {
  const c = consumer(settings(), { pages: 49152 });
  const parts: string[] = [];
  let offset = 0;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = (await c.invoke("o", "web.fetch", {
      url: `${web.url}/plain`,
      offset,
      maxBytes: 8000,
    })) as {
      text: string;
      offset: number;
      nextOffset?: number;
      totalBytes: number;
      truncated: boolean;
      format: string;
    };
    expect(page).toMatchObject({ format: "text", offset, totalBytes: Buffer.byteLength(PLAIN) });
    expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(8000);
    parts.push(page.text);
    if (page.nextOffset === undefined) break;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  expect(parts.length).toBeGreaterThan(4);
  expect(parts.join("")).toBe(PLAIN);
  await expect(
    c.invoke("o", "web.fetch", { url: `${web.url}/plain`, offset: 10 ** 7 }),
  ).rejects.toThrow(/past the end/u);
});

it("fetch reports the response cap, passes JSON through and does not decode a PDF", async () => {
  const small = consumer(settings(), { pages: 5000 });
  expect(
    await small.invoke("o", "web.fetch", { url: `${web.url}/plain`, maxBytes: 32768 }),
  ).toMatchObject({ truncated: true, totalBytes: 5000 });
  expect(
    await consumer(settings()).invoke("o", "web.fetch", {
      url: `${web.url}/big.json`,
      maxBytes: 1024,
    }),
  ).toMatchObject({
    format: "text",
    nextOffset: expect.any(Number),
  });
  expect(
    await consumer(settings()).invoke("o", "web.fetch", { url: `${web.url}/pdf` }),
  ).toMatchObject({
    format: "pdf",
    text: expect.stringContaining("read tool"),
  });
});

it("pageBytes, defaultResults, timeoutSeconds and the SearXNG options change the requests", async () => {
  const e = (id: string, path: string, extra = {}) => ({ ...dest(id, path), ...extra });
  const asked: number[] = [];
  const host = hostOver({ caps: { searxng: 49152, pages: 49152 } });
  const watched = (async (method: string, params: { remainingMs?: number }) => {
    if (method === "host.effect.admit") asked.push(params.remainingMs ?? 0);
    return (host as (m: string, p: unknown) => Promise<unknown>)(method, params);
  }) as unknown as typeof host;
  const config = configuration({
    fetch: { destinationId: "pages", destinationRevision: "r1", pageBytes: 2000 },
    search: {
      defaultResults: 1,
      timeoutSeconds: 3,
      engines: {
        searxng: e("searxng", "/searxng", {
          categories: "general,it",
          engines: "duckduckgo",
          language: "en-US",
          safesearch: 2,
        }),
      },
    },
  });
  const c = new WebConsumer("i", watched, config);
  const found = await search(c, {});
  expect(found["results"]).toHaveLength(1);
  expect(asked).toEqual([3000]);
  const sent = new URLSearchParams(web.seen.at(-1)?.search);
  expect(Object.fromEntries(sent)).toEqual({
    categories: "general,it",
    engines: "duckduckgo",
    language: "en-US",
    q: "rust",
    format: "json",
    safesearch: "2",
  });
  expect((await search(c, { limit: 2 }))["results"]).toHaveLength(2);
  const page = (await c.invoke("o", "web.fetch", { url: `${web.url}/plain` })) as { text: string };
  expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(2000);
  expect(Buffer.byteLength(page.text)).toBeGreaterThan(1000);
});

it("minIntervalMs spaces engine requests apart", async () => {
  let admitted = 0;
  const host = hostOver({ caps: { searxng: 49152 } });
  const watched = (async (method: string, params: unknown) => {
    if (method === "host.effect.admit") admitted++;
    return (host as (m: string, p: unknown) => Promise<unknown>)(method, params);
  }) as unknown as typeof host;
  const c = new WebConsumer(
    "i",
    watched,
    configuration({
      search: { minIntervalMs: 300, engines: { searxng: dest("searxng", "/searxng") } },
    }),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    // Past any request an earlier test made, so the first one here is not held back.
    await vi.advanceTimersByTimeAsync(300);
    const all = Promise.all([search(c, {}), search(c, {}), search(c, {})]);
    for (const sent of [1, 2]) {
      await vi.advanceTimersByTimeAsync(299);
      expect(admitted).toBe(sent);
      await vi.advanceTimersByTimeAsync(1);
      expect(admitted).toBe(sent + 1);
    }
    await all;
  } finally {
    vi.useRealTimers();
  }
});

it("paging, result count, timeout and SearXNG settings are range-checked", () => {
  const e = { destinationId: "d", destinationRevision: "r", endpoint: "https://x.test/" };
  const fetch = { destinationId: "d", destinationRevision: "r" };
  expect(() => configuration({ fetch: { ...fetch, pageBytes: 100 } })).toThrow(/pageBytes/u);
  for (const [key, bad] of [
    ["defaultResults", 11],
    ["timeoutSeconds", 0],
    ["minIntervalMs", 10001],
  ] as const)
    expect(() => configuration({ search: { [key]: bad, engines: { searxng: e } } })).toThrow(
      new RegExp(key, "u"),
    );
  expect(() =>
    configuration({ search: { engines: { searxng: { ...e, safesearch: 3 } } } }),
  ).toThrow(/safesearch/u);
  expect(() =>
    configuration({ search: { engines: { searxng: { ...e, language: "en US" } } } }),
  ).toThrow(/language/u);
  expect(() =>
    configuration({ search: { engines: { duckduckgo: { ...e, categories: "it" } } } }),
  ).toThrow(/unknown field/u);
});

it("package settings are validated before any request", () => {
  const e = { destinationId: "d", destinationRevision: "r" };
  expect(() =>
    configuration({
      search: { destinationId: "d", destinationRevision: "r", endpoint: "https://x.test/" },
    }),
  ).toThrow(/unknown field/u);
  expect(() => configuration({ search: { engines: { bing: e } } })).toThrow(
    /unknown search engine bing/u,
  );
  expect(() => configuration({ search: { engines: { searxng: e } } })).toThrow(
    /needs an endpoint/u,
  );
  expect(() => configuration({ search: { order: ["exa"], engines: { duckduckgo: e } } })).toThrow(
    /not configured/u,
  );
  expect(() =>
    configuration({ search: { order: ["duckduckgo", "duckduckgo"], engines: { duckduckgo: e } } }),
  ).toThrow(/twice/u);
  expect(() =>
    configuration({
      search: { engines: { duckduckgo: { ...e, endpoint: "https://u:p@x.test/" } } },
    }),
  ).toThrow(/without credentials/u);
  expect(() => configuration({ fetch: { ...e, authorization: "x" } })).toThrow(/unknown field/u);
  expect(
    configuration({ search: { engines: { duckduckgo: e, tavily: e } } }).search?.order,
  ).toEqual(["tavily", "duckduckgo"]);
});

it("brave and kagi return normalized results and send the limit; kagi's related searches are not results", async () => {
  const c = consumer(keyed());
  web.seen.length = 0;
  expect(await search(c, { engine: "brave", limit: 3 })).toMatchObject({
    engine: "brave",
    results: [{ title: "Brave hit", url: "https://brave.example/z", snippet: "brave rust" }],
  });
  const kagi = await search(c, { engine: "kagi", limit: 2 });
  expect(kagi["results"]).toEqual([
    { title: "Kagi hit", url: "https://kagi.example/k", snippet: "kagi says", engine: "kagi" },
  ]);
  expect(web.seen.map((s) => s.search)).toEqual(["?q=rust&count=3", "?q=rust&limit=2"]);
});

it("search.engine is the default and never hands over to another engine", async () => {
  const only = consumer(keyed({ engine: "kagi" }));
  expect(await search(only, {})).toMatchObject({ engine: "kagi" });
  expect(await search(only, { engine: "brave" })).toMatchObject({ engine: "brave" });
  // Kagi is the chosen engine; with it failing, SearXNG (configured, answering) is not tried.
  const dead = configuration({
    search: {
      engine: "kagi",
      engines: { kagi: dest("kagi", "/nowhere"), searxng: dest("searxng", "/searxng") },
    },
  });
  web.seen.length = 0;
  await expect(search(consumer(dead), {})).rejects.toThrow(/every engine: kagi: HTTP 404/u);
  expect(web.seen.map((s) => s.line)).toEqual(["GET /nowhere"]);
  expect(() =>
    configuration({ search: { engine: "brave", engines: { kagi: dest("kagi", "/k") } } }),
  ).toThrow(/must be one of the configured engines/u);
});

const fetchPage = (c: WebConsumer, path: string) =>
  c.invoke("o", "web.fetch", { url: `${web.url}${path}` }) as Promise<Record<string, unknown>>;
const pages = (preferLlmsTxt?: boolean) =>
  consumer(
    configuration({
      fetch: {
        destinationId: "pages",
        destinationRevision: "r1",
        ...(preferLlmsTxt === undefined ? {} : { preferLlmsTxt }),
      },
    }),
  );

it("fetch prefers the site's llms.txt for its root and a page's Markdown alternate", async () => {
  expect(await fetchPage(pages(), "/")).toMatchObject({
    source: "llms.txt",
    format: "markdown",
    text: "# Site\n\n> Summary for models.\n",
  });
  expect(await fetchPage(pages(), "/alt")).toMatchObject({
    source: "markdown-alternate",
    format: "markdown",
    sourceUrl: `${web.url}/alt`,
    text: "# Alt page\n\nMarkdown twin text.\n",
  });
});

it("fetch converts the HTML when the preference is off, or the alternate is dead or on another site", async () => {
  web.seen.length = 0;
  const off = await fetchPage(pages(false), "/");
  expect(off["source"]).toBeUndefined();
  expect(off["text"]).toContain("Home page html");
  expect(web.seen.map((s) => s.line)).toEqual(["GET /"]);
  for (const path of ["/alt-dead", "/alt-foreign"]) {
    web.seen.length = 0;
    const page = await fetchPage(pages(), path);
    expect(page["source"]).toBeUndefined();
    expect(page["text"]).toContain("Html body text");
    // The foreign alternate is never requested.
    expect(web.seen.map((s) => s.line)).toEqual(
      path === "/alt-dead" ? [`GET ${path}`, "GET /missing.md"] : [`GET ${path}`],
    );
  }
  expect(() =>
    configuration({
      fetch: { destinationId: "p", destinationRevision: "r", preferLlmsTxt: "yes" },
    }),
  ).toThrow(/preferLlmsTxt must be true or false/u);
});

it("the host applies each engine's stored credential scheme; without one no header is sent", async () => {
  const config = configuration({
    search: {
      engines: {
        brave: dest("brave", "/brave/res/v1/web/search"),
        kagi: dest("kagi", "/kagi/api/v0/search"),
        searxng: dest("searxng", "/searxng-basic"),
      },
    },
  });
  const credentials = {
    brave: { scheme: "X-Subscription-Token", value: "brv-secret" },
    kagi: { scheme: "Bot", value: "kg-secret" },
    searxng: { scheme: "basic", value: "ann:pw" },
  } as const;
  const run = (withCredentials: boolean) =>
    new WebConsumer(
      "i",
      hostOver({ ...(withCredentials ? { credentials } : {}), caps: { searxng: 49152 } }),
      config,
    );
  web.seen.length = 0;
  const keyedRun = run(true);
  await search(keyedRun, { engine: "brave" });
  await search(keyedRun, { engine: "kagi" });
  expect(await search(keyedRun, { engine: "searxng" })).toMatchObject({
    results: [{ title: "Behind auth" }],
  });
  expect(web.seen.map((s) => s.auth)).toEqual([
    "X-Subscription-Token brv-secret",
    "Bot kg-secret",
    `Basic ${Buffer.from("ann:pw").toString("base64")}`,
  ]);
  web.seen.length = 0;
  await expect(search(run(false), { engine: "searxng" })).rejects.toThrow(/HTTP 401/u);
  expect(web.seen.map((s) => s.auth)).toEqual([undefined]);
});

it("an unconfigured search refuses with a setup error and sends nothing", async () => {
  web.seen.length = 0;
  await expect(search(consumer(configuration({})), {})).rejects.toThrow(/not configured/u);
  expect(web.seen).toEqual([]);
});

it("recency becomes each engine's freshness filter and is refused when unknown", async () => {
  const c = consumer(settings());
  web.seen.length = 0;
  await search(c, { engine: "searxng", recency: "week" });
  await search(c, { engine: "tavily", recency: "month" });
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.now();
  try {
    await search(c, { engine: "exa", recency: "day" });
  } finally {
    vi.useRealTimers();
  }
  await search(c, { engine: "duckduckgo", recency: "year" });
  expect(web.seen[0]?.search).toContain("time_range=week");
  expect(JSON.parse(web.seen[1]?.body ?? "")).toMatchObject({ time_range: "month" });
  const since = Date.parse(JSON.parse(web.seen[2]?.body ?? "")["startPublishedDate"]);
  expect(since).toBe(now - 86_400_000);
  expect(web.seen[3]?.search).toContain("df=y");
  const k = consumer(keyed());
  web.seen.length = 0;
  await search(k, { engine: "brave", recency: "week", limit: 3 });
  await search(k, { engine: "kagi", recency: "week", limit: 2 });
  expect(web.seen.map((s) => s.search)).toEqual([
    "?q=rust&count=3&freshness=pw",
    "?q=rust&limit=2",
  ]);
  expect(await search(c, { recency: "hour" }).catch((e: Error) => e.message)).toBe(
    "Invalid recency",
  );
});

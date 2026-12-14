import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { configuration, WebConsumer, type Configuration } from "../src/consumer.ts";
import { ENGINE_IDS } from "../src/engines/index.ts";
import { fakeWeb, hostOver, type Fake } from "./fake-web.ts";

let web: Fake;
beforeAll(async () => {
  web = await fakeWeb();
});
beforeEach(() => {
  web.seen.length = 0;
});
afterAll(() => web.close());

/** Engine id -> where the fake serves it. */
const PATHS = {
  duckduckgo: "/ddg/html/",
  tavily: "/tavily/search",
  jina: "/jina/",
  perplexity: "/perplexity/search",
  firecrawl: "/firecrawl/v1/search",
  parallel: "/parallel/v1/search",
  hackernews: "/hn/api/v1/search",
  startpage: "/startpage/sp/search",
  ecosia: "/ecosia/search",
} as const;
const configured = (engines: Record<string, string>, order?: string[]): Configuration =>
  configuration({
    search: {
      ...(order ? { order } : {}),
      engines: Object.fromEntries(
        Object.entries(engines).map(([id, path]) => [
          id,
          { destinationId: id, destinationRevision: "r1", endpoint: `${web.url}${path}` },
        ]),
      ),
    },
  });
const use = (config: Configuration) =>
  new WebConsumer(
    "i",
    hostOver({
      tokens: { tavily: "tvly-secret", jina: "jina-secret", perplexity: "pplx-secret" },
      caps: Object.fromEntries(ENGINE_IDS.map((id) => [id, 98304])),
    }),
    config,
  );
const search = (c: WebConsumer, args: Record<string, unknown> = {}) =>
  c.invoke("o", "web.search", { query: "rust", ...args }) as Promise<Record<string, unknown>>;
const paths = () => web.seen.map((entry) => entry.line.split(" ")[1]);

it("T1: only the configured engine is contacted, also when it fails", async () => {
  const c = use(configured({ duckduckgo: "/empty-ddg/html/" }));
  await expect(search(c)).rejects.toThrow(/duckduckgo: No results/u);
  expect(paths()).toEqual(["/empty-ddg/html/"]);
});

it("T1: a failing first engine hands over only to the next configured one", async () => {
  const c = use(
    configured({ tavily: "/missing", duckduckgo: "/ddg/html/" }, ["tavily", "duckduckgo"]),
  );
  expect(await search(c)).toMatchObject({
    engine: "duckduckgo",
    skipped: [{ engine: "tavily", reason: expect.stringContaining("404") }],
  });
  expect(paths()).toEqual(["/missing", "/ddg/html/"]);
});

it("T2: with no search configuration nothing is sent and no engine is chosen", async () => {
  const c = use(configuration({ fetch: { destinationId: "pages", destinationRevision: "r1" } }));
  await expect(search(c)).rejects.toThrow(/Search engines not configured; no default provider/u);
  expect(web.seen).toEqual([]);
});

it("T3: the model naming an engine the profile did not configure is refused with no request", async () => {
  const c = use(configured({ tavily: PATHS.tavily, duckduckgo: PATHS.duckduckgo }));
  const unconfigured = [
    "jina",
    "perplexity",
    "firecrawl",
    "parallel",
    "hackernews",
    "startpage",
    "ecosia",
  ];
  expect(ENGINE_IDS).toEqual(expect.arrayContaining(unconfigured));
  for (const engine of unconfigured)
    await expect(search(c, { engine })).rejects.toThrow(
      new RegExp(`"${engine}" is not configured; configured: tavily, duckduckgo`, "u"),
    );
  expect(web.seen).toEqual([]);
});

it("T4: each new engine returns title, url, snippet and its own id, dropping non-web links", async () => {
  const expected: Record<string, { title: string; url: string; snippet: string }[]> = {
    jina: [{ title: "Jina hit", url: "https://jina.example/a", snippet: "jina says" }],
    perplexity: [{ title: "Perplexity hit", url: "https://pplx.example/p", snippet: "pplx says" }],
    firecrawl: [{ title: "Firecrawl hit", url: "https://fc.example/f", snippet: "fc says" }],
    parallel: [{ title: "Parallel hit", url: "https://par.example/p", snippet: "par says" }],
    hackernews: [
      { title: "HN story", url: "https://hn.example/s", snippet: "42 points, 7 comments" },
      {
        title: "Ask HN: rust?",
        url: "https://news.ycombinator.com/item?id=2",
        snippet: "3 points, 1 comments",
      },
    ],
    startpage: [
      {
        title: "Rust Programming Language",
        url: "https://www.rust-lang.org/",
        snippet: "A language empowering everyone to build reliable and efficient software.",
      },
      {
        title: "Rust (programming language) & its history",
        url: "https://en.wikipedia.org/wiki/Rust_(programming_language)",
        snippet: "Rust is a general-purpose programming language.",
      },
    ],
    ecosia: [
      {
        title: "Rust Programming Language",
        url: "https://www.rust-lang.org/",
        snippet: "Build reliable and efficient software.",
      },
      {
        title: "The Rust Book",
        url: "https://doc.rust-lang.org/book/",
        snippet: "thumbnail The book, in full.",
      },
    ],
  };
  for (const id of [
    "jina",
    "perplexity",
    "firecrawl",
    "parallel",
    "hackernews",
    "startpage",
    "ecosia",
  ]) {
    const results = expected[id] ?? [];
    const c = use(configured({ [id]: PATHS[id as keyof typeof PATHS] }));
    const found = await search(c);
    expect(found, id).toMatchObject({ engine: id });
    expect(found["results"], id).toEqual(results.map((hit) => ({ ...hit, engine: id })));
  }
});

it("each new engine sends the shape its service documents, and only the host adds the key", async () => {
  const c = use(
    configured(
      {
        jina: PATHS.jina,
        perplexity: PATHS.perplexity,
        firecrawl: PATHS.firecrawl,
        parallel: PATHS.parallel,
        hackernews: PATHS.hackernews,
      },
      ["jina", "perplexity", "firecrawl", "parallel", "hackernews"],
    ),
  );
  for (const engine of ["jina", "perplexity", "firecrawl", "parallel", "hackernews"])
    await search(c, { query: "a b/c", limit: 3, recency: "week", engine });
  const [jina, pplx, fire, par, hn] = web.seen;
  expect(jina?.line).toBe("GET /jina/a%20b%2Fc");
  expect(jina?.search).toBe("?count=3");
  expect(jina?.auth).toBe("Bearer jina-secret");
  expect(JSON.parse(pplx?.body ?? "")).toEqual({
    query: "a b/c",
    max_results: 3,
    search_recency_filter: "week",
  });
  expect(pplx?.auth).toBe("Bearer pplx-secret");
  expect(JSON.parse(fire?.body ?? "")).toEqual({ query: "a b/c", limit: 3, tbs: "qdr:w" });
  expect(JSON.parse(par?.body ?? "")).toMatchObject({
    objective: "a b/c",
    search_queries: ["a b/c"],
  });
  const hnQuery = new URLSearchParams(hn?.search);
  expect([hnQuery.get("query"), hnQuery.get("tags"), hnQuery.get("hitsPerPage")]).toEqual([
    "a b/c",
    "story",
    "3",
  ]);
  expect(hnQuery.get("numericFilters")).toMatch(/^created_at_i>\d+$/u);
  expect(hn?.auth).toBeUndefined();
});

for (const [id, changed, what] of [
  ["startpage", "/startpage-changed/sp/search", "page"],
  ["startpage", "/startpage-inner/sp/search", "result layout"],
  ["ecosia", "/ecosia-changed/search", "page"],
  ["ecosia", "/ecosia-inner/search", "result layout"],
] as const) {
  it(`T5: a changed ${id} ${what} is a named error, never an empty success, and only the next configured engine is tried`, async () => {
    const c = use(configured({ [id]: changed, duckduckgo: PATHS.duckduckgo }, [id, "duckduckgo"]));
    const found = await search(c);
    expect(found).toMatchObject({
      engine: "duckduckgo",
      skipped: [{ engine: id, reason: `${id} returned a page SyPi couldn't read` }],
    });
    expect((found["results"] as { engine: string }[]).map((hit) => hit.engine)).toContain(
      "duckduckgo",
    );
    expect(found["results"]).not.toContainEqual(expect.objectContaining({ engine: id }));
    expect(paths()).toEqual([changed, PATHS.duckduckgo]);
    web.seen.length = 0;
    // Alone, the unreadable page is a failure that names the engine.
    await expect(search(use(configured({ [id]: changed })))).rejects.toThrow(
      new RegExp(`${id}: ${id} returned a page SyPi couldn't read`, "u"),
    );
    expect(paths()).toEqual([changed]);
  });
}

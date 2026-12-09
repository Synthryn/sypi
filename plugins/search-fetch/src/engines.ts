import { decode, parse, textOf, walk, type El } from "./dom.ts";

export const ENGINE_IDS = ["searxng", "tavily", "exa", "brave", "kagi", "duckduckgo"] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export const RECENCIES = ["day", "week", "month", "year"] as const;
export type Recency = (typeof RECENCIES)[number];
const RECENCY_DAYS: Readonly<Record<Recency, number>> = { day: 1, week: 7, month: 31, year: 366 };

export type Hit = {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly engine: EngineId;
};
interface EngineRequest {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}
export interface Engine {
  readonly id: EngineId;
  /** The service's public endpoint; `undefined` when the user must supply their own (SearXNG). */
  readonly endpoint: string | undefined;
  /** HTML pages survive a cut at the response cap; JSON does not. */
  readonly tolerantOfCut: boolean;
  request(
    endpoint: string,
    query: string,
    limit: number,
    params: Readonly<Record<string, string>>,
    /** Only results from this recent span; engines without a freshness filter ignore it. */
    recency?: Recency,
  ): EngineRequest;
  parse(body: string, engine: EngineId): Hit[];
}

const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, max) : "";
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const webUrl = (value: unknown): string => {
  const raw = text(value, 2048);
  try {
    return ["http:", "https:"].includes(new URL(raw).protocol) ? raw : "";
  } catch {
    return "";
  }
};
/** The JSON list a service returns, found at `path` (`["results"]` for most). */
function results(body: string, path: readonly string[] = ["results"]): unknown[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error("The search response was not valid JSON");
  }
  let list: unknown = data;
  for (const key of path) list = object(list)?.[key];
  if (!Array.isArray(list)) throw new Error("Unsupported search provider response");
  return list;
}
const hits = (
  list: readonly unknown[],
  engine: EngineId,
  snippet: (item: Record<string, unknown>) => unknown,
): Hit[] =>
  list.flatMap((item): Hit[] => {
    const entry = object(item);
    const url = webUrl(entry?.["url"]);
    if (!entry || !url) return [];
    return [
      { title: text(entry["title"], 512) || url, url, snippet: text(snippet(entry), 512), engine },
    ];
  });
const withQuery = (endpoint: string, params: Record<string, string>): string => {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
};

const searxng: Engine = {
  id: "searxng",
  endpoint: undefined,
  tolerantOfCut: false,
  request: (endpoint, query, _limit, params, recency) => ({
    method: "GET",
    url: withQuery(endpoint, {
      ...params,
      q: query,
      format: "json",
      ...(recency ? { time_range: recency } : {}),
    }),
    headers: { Accept: "application/json" },
    body: "",
  }),
  parse: (body, engine) => hits(results(body), engine, (item) => item["content"]),
};

/** The destination's stored token becomes `Authorization: Bearer`; the plugin never sees it. */
const post = (url: string, payload: unknown): EngineRequest => ({
  method: "POST",
  url,
  headers: { Accept: "application/json", "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});
const tavily: Engine = {
  id: "tavily",
  endpoint: "https://api.tavily.com/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, {
      query,
      max_results: limit,
      search_depth: "basic",
      ...(recency ? { time_range: recency } : {}),
    }),
  parse: (body, engine) => hits(results(body), engine, (item) => item["content"]),
};
const exa: Engine = {
  id: "exa",
  endpoint: "https://api.exa.ai/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, {
      query,
      numResults: limit,
      contents: { text: { maxCharacters: 400 } },
      ...(recency
        ? {
            startPublishedDate: new Date(
              Date.now() - RECENCY_DAYS[recency] * 86_400_000,
            ).toISOString(),
          }
        : {}),
    }),
  parse: (body, engine) =>
    hits(results(body), engine, (item) => {
      const highlights = item["highlights"];
      return item["text"] ?? (Array.isArray(highlights) ? highlights.join(" ") : item["summary"]);
    }),
};

/** The stored token is sent as `X-Subscription-Token` (credential scheme of the same name). */
const brave: Engine = {
  id: "brave",
  endpoint: "https://api.search.brave.com/res/v1/web/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) => ({
    method: "GET",
    url: withQuery(endpoint, {
      q: query,
      count: String(limit),
      ...(recency ? { freshness: `p${recency[0]}` } : {}),
    }),
    headers: { Accept: "application/json" },
    body: "",
  }),
  parse: (body, engine) =>
    hits(results(body, ["web", "results"]), engine, (item) => item["description"]),
};
/** The stored token is sent as `Authorization: Bot` (credential scheme `Bot`). */
const kagi: Engine = {
  id: "kagi",
  endpoint: "https://kagi.com/api/v0/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit) => ({
    method: "GET",
    url: withQuery(endpoint, { q: query, limit: String(limit) }),
    headers: { Accept: "application/json" },
    body: "",
  }),
  parse: (body, engine) =>
    // Kagi mixes related-search entries (t: 1) into `data`; only t: 0 entries are results.
    hits(
      results(body, ["data"]).filter((item) => object(item)?.["t"] === 0),
      engine,
      (item) => item["snippet"],
    ),
};

const flag = (el: El, name: string) => (el.attrs["class"] ?? "").split(/\s+/u).includes(name);

/** DuckDuckGo wraps result links in a redirect that carries the real address in `uddg`. */
function unwrap(href: string): string {
  try {
    const url = new URL(decode(href), "https://duckduckgo.com");
    const target = url.searchParams.get("uddg");
    // An ad redirect (`/y.js`) has no `uddg`; it is never a result.
    return target ? webUrl(target) : url.hostname === "duckduckgo.com" ? "" : webUrl(url.href);
  } catch {
    return "";
  }
}
const duckduckgo: Engine = {
  id: "duckduckgo",
  endpoint: "https://html.duckduckgo.com/html/",
  tolerantOfCut: true,
  request: (endpoint, query, _limit, _params, recency) => ({
    method: "GET",
    url: withQuery(endpoint, { q: query, ...(recency ? { df: recency[0] ?? "" } : {}) }),
    headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; SyPi search)" },
    body: "",
  }),
  parse(body, engine) {
    const found: Hit[] = [];
    const root = parse(body);
    walk(root, (el) => {
      if (el.tag !== "a" || !flag(el, "result__a")) return;
      const url = unwrap(el.attrs["href"] ?? "");
      if (!url) return;
      // The excerpt is the snippet link inside the same result block.
      let block: El | undefined = el.parent;
      while (block && !flag(block, "result")) block = block.parent;
      let snippet = "";
      if (block)
        walk(block, (inner) => {
          if (!snippet && inner.tag === "a" && flag(inner, "result__snippet"))
            snippet = textOf(inner);
        });
      found.push({ title: text(textOf(el), 512) || url, url, snippet: text(snippet, 512), engine });
    });
    if (found.length === 0)
      throw new Error("No results were found; DuckDuckGo may be limiting automated requests");
    return found;
  },
};

export const ENGINES: Readonly<Record<EngineId, Engine>> = {
  searxng,
  tavily,
  exa,
  brave,
  kagi,
  duckduckgo,
};

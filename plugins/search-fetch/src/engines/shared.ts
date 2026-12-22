import { walk, type El } from "../dom.ts";

/** Engines the plugin can talk to. Being listed here only makes an engine configurable; nothing is sent until a profile configures it. */
export const ENGINE_IDS = [
  "searxng",
  "tavily",
  "exa",
  "brave",
  "kagi",
  "duckduckgo",
  "jina",
  "perplexity",
  "firecrawl",
  "parallel",
  "hackernews",
  "startpage",
  "ecosia",
  "marginalia",
  "yacy",
  "serper",
] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export const RECENCIES = ["day", "week", "month", "year"] as const;
export type Recency = (typeof RECENCIES)[number];
export const RECENCY_DAYS: Readonly<Record<Recency, number>> = {
  day: 1,
  week: 7,
  month: 31,
  year: 366,
};
/** Google's freshness parameter, as its result APIs take it. */
export const GOOGLE_TBS: Readonly<Record<Recency, string>> = {
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};

export type Hit = {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly engine: EngineId;
};
export interface EngineRequest {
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

export const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, max) : "";
export const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
export const webUrl = (value: unknown): string => {
  const raw = text(value, 2048);
  try {
    return ["http:", "https:"].includes(new URL(raw).protocol) ? raw : "";
  } catch {
    return "";
  }
};
export function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("The search response was not valid JSON");
  }
}
/** The JSON list a service returns, found at `path` (`["results"]` for most). */
export function results(body: string, path: readonly string[] = ["results"]): unknown[] {
  let list: unknown = json(body);
  for (const key of path) list = object(list)?.[key];
  if (!Array.isArray(list)) throw new Error("Unsupported search provider response");
  return list;
}
export const hits = (
  list: readonly unknown[],
  engine: EngineId,
  snippet: (item: Record<string, unknown>) => unknown,
): Hit[] =>
  list.flatMap((item): Hit[] => {
    const entry = object(item);
    const url = webUrl(entry?.["url"]);
    if (!entry || !url) return [];
    return [
      {
        title: text(entry["title"], 512) || url,
        url,
        snippet: text(snippet(entry), 512),
        engine,
      },
    ];
  });
export const withQuery = (endpoint: string, params: Record<string, string>): string => {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
};
/** The destination's stored token becomes the credential header; the plugin never sees it. */
export const post = (url: string, payload: unknown): EngineRequest => ({
  method: "POST",
  url,
  headers: { Accept: "application/json", "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});
export const get = (url: string, accept = "application/json"): EngineRequest => ({
  method: "GET",
  url,
  headers: { Accept: accept },
  body: "",
});

export const flag = (el: El, name: string) =>
  (el.attrs["class"] ?? "").split(/\s+/u).includes(name);
export function find(root: El, match: (el: El) => boolean): El[] {
  const found: El[] = [];
  walk(root, (el) => {
    if (match(el)) found.push(el);
  });
  return found;
}
/** A results page whose layout SyPi no longer recognises: never an empty success. */
export const unreadable = (id: EngineId): Error =>
  new Error(`${id} returned a page SyPi couldn't read`);

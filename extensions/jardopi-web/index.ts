/**
 * jardopi-web — key-free web access for Pi (fetch + search), SSRF-safe.
 *
 * ONE `web` tool (L2): op:fetch turns a URL into readability-cleaned,
 * length-capped markdown (HTML + PDF); op:search returns ranked results from
 * the key-free DuckDuckGo HTML endpoint. NO API keys exist anywhere in this
 * extension — the default path is zero-config, and the only alternatives are
 * local, self-hosted backends selected (never keyed) via the active profile's
 * `web` section. All traffic flows through mandatory SSRF guards and an honest
 * jardopi-web User-Agent (L6: identify truthfully, impersonate nobody).
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, readProfile } from "../../core/index.ts";
import { DEFAULT_MAX_CHARS, fetchPage, type PageResult } from "./content.ts";
import { Crawl4aiManager, crawl4aiFetchPage, crawl4aiSearch } from "./crawl4ai.ts";
import { ddgSearch, searxngSearch, type SearchItem } from "./search.ts";
import { defaultIO, type WebIO } from "./ssrf.ts";

export type FetchBackendName = "plain" | "crawl4ai";
export type SearchBackendName = "ddg" | "searxng" | "crawl4ai";

/**
 * Backend SELECTION lives in the active profile's `web` section — names and
 * local URLs only, never credentials. There is no key slot by design.
 */
export interface WebConfig {
  fetchBackend: FetchBackendName;
  searchBackend: SearchBackendName;
  /** Base URL of a self-hosted SearXNG instance (searchBackend: "searxng"). */
  searxngUrl?: string;
  /** Opt-in placeholder — browser-cookie reuse is NOT implemented yet. */
  cookieReuse: boolean;
}

/** Read the `web` section of the active profile (defaults when absent). */
export function webConfig(cwd: string): WebConfig {
  const config: WebConfig = { fetchBackend: "plain", searchBackend: "ddg", cookieReuse: false };
  const profile: unknown = readProfile(activeProfile(cwd));
  if (typeof profile !== "object" || profile === null) return config;
  const section = (profile as Record<string, unknown>)["web"];
  if (typeof section !== "object" || section === null) return config;
  const web = section as Record<string, unknown>;
  if (web["fetchBackend"] === "crawl4ai") config.fetchBackend = "crawl4ai";
  if (web["searchBackend"] === "searxng" || web["searchBackend"] === "crawl4ai") {
    config.searchBackend = web["searchBackend"];
  }
  if (typeof web["searxngUrl"] === "string" && web["searxngUrl"] !== "") {
    config.searxngUrl = web["searxngUrl"];
  }
  if (web["cookieReuse"] === true) config.cookieReuse = true;
  return config;
}

/** Pluggable fetch backend: URL → rendered page. */
export interface FetchBackend {
  readonly name: FetchBackendName;
  fetch(
    url: string,
    maxChars: number,
    io: WebIO,
    crawler: Crawl4aiManager,
    signal?: AbortSignal,
  ): Promise<PageResult>;
}

/** Pluggable search backend: query → ranked results. */
export interface SearchBackend {
  readonly name: SearchBackendName;
  search(
    query: string,
    limit: number,
    config: WebConfig,
    io: WebIO,
    crawler: Crawl4aiManager,
    signal?: AbortSignal,
  ): Promise<SearchItem[]>;
}

export const FETCH_BACKENDS: Record<FetchBackendName, FetchBackend> = {
  plain: {
    name: "plain",
    fetch: (url, maxChars, io, _crawler, signal) => fetchPage(url, maxChars, io, signal),
  },
  crawl4ai: {
    name: "crawl4ai",
    fetch: (url, maxChars, io, crawler, signal) =>
      crawl4aiFetchPage(url, maxChars, io, crawler, signal),
  },
};

export const SEARCH_BACKENDS: Record<SearchBackendName, SearchBackend> = {
  ddg: {
    name: "ddg",
    search: (query, limit, _config, io, _crawler, signal) => ddgSearch(query, limit, io, signal),
  },
  searxng: {
    name: "searxng",
    search: (query, limit, config, io, _crawler, signal) => {
      if (config.searxngUrl === undefined) {
        return Promise.reject(
          new Error('searchBackend "searxng" needs web.searxngUrl in the active profile'),
        );
      }
      return searxngSearch(query, limit, config.searxngUrl, io, signal);
    },
  },
  crawl4ai: {
    name: "crawl4ai",
    search: (query, limit, _config, io, crawler, signal) =>
      crawl4aiSearch(query, limit, io, crawler, signal),
  },
};

/** Render search results compactly: rank, title, URL, one snippet line. */
export function formatResults(items: readonly SearchItem[]): string {
  if (items.length === 0) {
    return "no results (the endpoint may be rate-limiting — retry, or simplify the query)";
  }
  return items
    .map((item, index) => {
      const head = `${index + 1}. ${item.title} — ${item.url}`;
      return item.snippet === "" ? head : `${head}\n   ${item.snippet}`;
    })
    .join("\n");
}

export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 10;

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || Number.isNaN(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT);
}

function clampChars(maxChars: number | undefined): number {
  if (maxChars === undefined || Number.isNaN(maxChars) || maxChars < 1) return DEFAULT_MAX_CHARS;
  return Math.floor(maxChars);
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("fetch"), Type.Literal("search")], {
    description: "fetch: URL → cleaned markdown · search: query → ranked results",
  }),
  url: Type.Optional(Type.String({ description: "URL to fetch (op:fetch)" })),
  query: Type.Optional(Type.String({ description: "Search query (op:search)" })),
  maxChars: Type.Optional(
    Type.Number({
      description: `Max chars of page content (op:fetch, default ${DEFAULT_MAX_CHARS})`,
    }),
  ),
  limit: Type.Optional(
    Type.Number({
      description: `Max results (op:search, default ${DEFAULT_LIMIT}, cap ${MAX_LIMIT})`,
    }),
  ),
});

interface WebDetails {
  op: string;
  backend: string;
  url?: string;
  status?: number;
  contentType?: string;
  truncated?: boolean;
  count?: number;
}

function ok(
  text: string,
  details: WebDetails,
): { content: Array<{ type: "text"; text: string }>; details: WebDetails } {
  return { content: [{ type: "text", text }], details };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/**
 * Wire the `web` tool onto Pi with an injected network surface plus the
 * optional Crawl4AI tier: a lazily-spawned crawler owned by `crawler` that
 * self-provisions (venv + headless Chromium) inline on its first use, and a
 * session_shutdown hook that reaps it. The default tier never touches any of
 * that.
 */
export function registerWeb(
  pi: ExtensionAPI,
  io: WebIO,
  crawler: Crawl4aiManager = new Crawl4aiManager(),
): void {
  pi.on("session_shutdown", () => {
    crawler.shutdown();
  });
  pi.registerTool({
    name: "web",
    label: "Web",
    description:
      "Key-free web access. op:fetch — URL → readability-cleaned markdown " +
      "(HTML + PDF), boilerplate-stripped and length-capped. op:search — " +
      "DuckDuckGo (no API key) ranked results. Private/internal addresses are " +
      "always refused (SSRF guard).",
    parameters,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      // Crawl4AI-tier calls self-provision (venv + browser) inline on first use;
      // single-flight lives in the crawler, so concurrent calls wait on one
      // install. The default (plain/ddg/searxng) tier never triggers this.
      const provisionIfCrawl4ai = async (backendName: string): Promise<void> => {
        if (backendName !== "crawl4ai") return;
        await crawler.ensureProvisioned(
          (command, args, options) => pi.exec(command, args, options),
          (message) => {
            ctx.ui.notify(message, "info");
          },
        );
      };
      try {
        if (params.op === "fetch") {
          if (params.url === undefined || params.url.trim() === "") {
            return fail("op:fetch requires a url");
          }
          const config = webConfig(ctx.cwd);
          const backend = FETCH_BACKENDS[config.fetchBackend];
          await provisionIfCrawl4ai(backend.name);
          const page = await backend.fetch(
            params.url.trim(),
            clampChars(params.maxChars),
            io,
            crawler,
            signal,
          );
          let text = page.markdown;
          if (config.cookieReuse) {
            text +=
              "\n\n[note: web.cookieReuse is configured but not implemented — fetched without cookies]";
          }
          return ok(text, {
            op: "fetch",
            backend: backend.name,
            url: page.url,
            status: page.status,
            contentType: page.contentType,
            truncated: page.truncated,
          });
        }
        if (params.query === undefined || params.query.trim() === "") {
          return fail("op:search requires a query");
        }
        const config = webConfig(ctx.cwd);
        const backend = SEARCH_BACKENDS[config.searchBackend];
        await provisionIfCrawl4ai(backend.name);
        const items = await backend.search(
          params.query.trim(),
          clampLimit(params.limit),
          config,
          io,
          crawler,
          signal,
        );
        return ok(formatResults(items), {
          op: "search",
          backend: backend.name,
          count: items.length,
        });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerWeb(pi, defaultIO());
}

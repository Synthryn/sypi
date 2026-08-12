/**
 * Key-free web access for SyPi (fetch + search), SafeHttp-guarded: ONE `web`
 * tool (op:fetch URL→cleaned markdown, op:search chained backends, op:research,
 * op:map). No API keys; alternatives are local self-hosted backends selected
 * via the profile's `web` section.
 */
import { Type } from "typebox";
import { genericToolCard, toolCardRenderers } from "@synthryn/sypi-coding-agent/extension-api";
import { runSearchChain } from "./chain.js";
import {
  DEFAULT_MAX_CHARS,
  clampMaxChars as clampChars,
  MAX_MAX_CHARS,
  maxCharsCeilingNote,
} from "./content.js";
import { Crawl4aiManager, crawl4aiFetchPage, crawl4aiSearch } from "./crawl4ai.js";
import { hostWebIo } from "./guard.js";
import { fetchLlmsTxt, isRootUrl } from "./llms.js";
import { nativeAccess, nativeSearch, nativeSearchRefusal } from "./native.js";
import { ddgLiteSearch, ddgSearch, mojeekSearch, searxngSearch } from "./search.js";
import { formatSiteMap, mapSite } from "./sitemap.js";
import { tieredFetch } from "./tiered.js";
/**
 * The chain used when the profile names none: native first (a provider that
 * answers search beats scraping it), then the two DuckDuckGo endpoints and
 * Mojeek. Self-hosted backends are absent — they need a service the user runs,
 * so they are opted into, never assumed.
 */
export const DEFAULT_SEARCH_CHAIN = ["native", "ddg", "ddg-lite", "mojeek"];
const SEARCH_BACKEND_NAMES = ["native", "ddg", "ddg-lite", "mojeek", "searxng", "crawl4ai"];
function asSearchBackendName(value) {
  return SEARCH_BACKEND_NAMES.find((name) => name === value);
}
/**
 * Decode the host-resolved `web` settings block without exposing raw profiles.
 *
 * `searchChain` states the whole order and `searchBackend` names ONE backend,
 * so a profile carrying both is read chain-first. Either way an explicit
 * selection outranks the default: a user who named engines chose them, and
 * falling through to a public endpoint they declined would be the wrong
 * reading — so an unrecognised chain drops to `searchBackend` before it drops
 * to the default.
 */
export function webConfig(settings) {
  const config = {
    fetchBackend: "plain",
    searchChain: DEFAULT_SEARCH_CHAIN,
  };
  if (typeof settings !== "object" || settings === null) return config;
  const web = settings;
  if (web["fetchBackend"] === "crawl4ai") config.fetchBackend = "crawl4ai";
  const chain = web["searchChain"];
  const pinned = asSearchBackendName(web["searchBackend"]);
  const names = Array.isArray(chain)
    ? chain.map(asSearchBackendName).filter((name) => name !== undefined)
    : [];
  if (names.length > 0) config.searchChain = names;
  else if (pinned !== undefined) config.searchChain = [pinned];
  if (typeof web["searxngUrl"] === "string" && web["searxngUrl"] !== "") {
    config.searxngUrl = web["searxngUrl"];
  }
  return config;
}
function strArg(args, key) {
  if (typeof args !== "object" || args === null) return undefined;
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}
export const SEARCH_BACKENDS = {
  native: {
    name: "native",
    search: ({ query, limit, access, io, signal }) => {
      const refusal = nativeSearchRefusal(access);
      if (refusal !== undefined || access === undefined) {
        return Promise.reject(new Error(refusal ?? "no active model"));
      }
      return nativeSearch(query, limit, access, io, signal);
    },
  },
  ddg: {
    name: "ddg",
    search: ({ query, limit, io, signal }) => ddgSearch(query, limit, io, signal),
  },
  "ddg-lite": {
    name: "ddg-lite",
    search: ({ query, limit, io, signal }) => ddgLiteSearch(query, limit, io, signal),
  },
  mojeek: {
    name: "mojeek",
    search: ({ query, limit, io, signal }) => mojeekSearch(query, limit, io, signal),
  },
  searxng: {
    name: "searxng",
    search: ({ query, limit, config, io, signal }) => {
      if (config.searxngUrl === undefined) {
        return Promise.reject(
          new Error('backend "searxng" needs web.searxngUrl in the active profile'),
        );
      }
      return searxngSearch(query, limit, config.searxngUrl, io, signal);
    },
  },
  crawl4ai: {
    name: "crawl4ai",
    search: ({ query, limit, io, crawler, signal }) =>
      crawl4aiSearch(query, limit, io, crawler, signal),
  },
};
export function formatResults(items) {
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
/** op:research: how many top hits get their full content extracted. */
export const DEFAULT_TOP_K = 3;
export const MAX_TOP_K = 5;
/** op:research: smaller per-body cap than op:fetch, since k bodies share a turn. */
export const DEFAULT_RESEARCH_CHARS = 6_000;
/** op:map: URL-inventory caps (larger than search, still bounded/token-lean). */
export const DEFAULT_MAP_LIMIT = 50;
export const MAX_MAP_LIMIT = 200;
function clampLimit(limit) {
  if (limit === undefined || Number.isNaN(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT);
}
function clampTopK(topK) {
  if (topK === undefined || Number.isNaN(topK)) return DEFAULT_TOP_K;
  return Math.min(Math.max(1, Math.floor(topK)), MAX_TOP_K);
}
function clampMapLimit(limit) {
  if (limit === undefined || Number.isNaN(limit)) return DEFAULT_MAP_LIMIT;
  return Math.min(Math.max(1, Math.floor(limit)), MAX_MAP_LIMIT);
}
const parameters = Type.Object({
  op: Type.Union(
    [Type.Literal("fetch"), Type.Literal("search"), Type.Literal("research"), Type.Literal("map")],
    {
      description:
        "fetch: URL → cleaned markdown · search: query → ranked results · " +
        "research: query → ranked results WITH full content for the top hits · " +
        "map: site/sitemap URL → URL inventory",
    },
  ),
  url: Type.Optional(Type.String({ description: "URL to fetch (op:fetch) or map (op:map)" })),
  query: Type.Optional(Type.String({ description: "Search query (op:search, op:research)" })),
  maxChars: Type.Optional(
    Type.Number({
      description: `Max chars per page body (op:fetch default ${DEFAULT_MAX_CHARS}, op:research default ${DEFAULT_RESEARCH_CHARS}, cap ${MAX_MAX_CHARS})`,
    }),
  ),
  limit: Type.Optional(
    Type.Number({
      description: `Max results (op:search/op:research default ${DEFAULT_LIMIT} cap ${MAX_LIMIT}) or URLs (op:map default ${DEFAULT_MAP_LIMIT} cap ${MAX_MAP_LIMIT})`,
    }),
  ),
  topK: Type.Optional(
    Type.Number({
      description: `op:research — how many top hits to fetch full content for (default ${DEFAULT_TOP_K}, cap ${MAX_TOP_K})`,
    }),
  ),
  llmsTxt: Type.Optional(
    Type.Boolean({
      description:
        "op:fetch — prefer a site's curated /llms.txt manifest over raw HTML on root fetches (default true; set false for the raw page)",
    }),
  ),
});
function ok(text, details) {
  return { content: [{ type: "text", text }], details };
}
function fail(message) {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}
/**
 * One fetch honoring the configured tier: crawl4ai goes straight to the
 * browser; plain runs the tiered plain→browser escalation. Shared by fetch ops.
 */
async function resolveFetch(rawUrl, maxChars, io, crawler, config, provision, signal) {
  if (config.fetchBackend === "crawl4ai") {
    await provision("crawl4ai");
    const page = await crawl4aiFetchPage(rawUrl, maxChars, io, crawler, signal);
    return { page, backend: "crawl4ai", escalated: false };
  }
  const tiered = await tieredFetch(rawUrl, maxChars, io, crawler, signal);
  const resolved = {
    page: tiered.page,
    backend: tiered.backend,
    escalated: tiered.escalated,
  };
  if (tiered.note !== undefined) resolved.note = tiered.note;
  return resolved;
}
/** Render a research combo: full content for the extracted hits, then the rest. */
function formatResearch(items, hits) {
  if (items.length === 0) {
    return "no results (the endpoint may be rate-limiting — retry, or simplify the query)";
  }
  const blocks = hits.map((hit, index) => {
    const head = `${index + 1}. ${hit.item.title} — ${hit.item.url}`;
    if (hit.error !== undefined) return `${head}\n   [content fetch failed: ${hit.error}]`;
    if (hit.page !== undefined) {
      const tag = hit.backend === undefined ? "" : ` (${hit.backend})`;
      return `${head}${tag}\n\n${hit.page.markdown}`;
    }
    return head;
  });
  let text = blocks.join("\n\n---\n\n");
  const rest = items.slice(hits.length);
  if (rest.length > 0) {
    const more = rest
      .map((item, index) => {
        const head = `${hits.length + index + 1}. ${item.title} — ${item.url}`;
        return item.snippet === "" ? head : `${head}\n   ${item.snippet}`;
      })
      .join("\n");
    text += `\n\n---\n\nMore results (no content extracted):\n${more}`;
  }
  return text;
}
/** Turn the configured chain into legs, provisioning a leg only if it runs. */
function searchChain(request, provision) {
  return request.config.searchChain.map((name) => ({
    backend: name,
    run: async () => {
      await provision(name);
      return await SEARCH_BACKENDS[name].search(request);
    },
  }));
}
/** search-then-extract: rank hits, then fetch full content for the top-k in one op. */
async function runResearch(request, topK, maxChars, provision) {
  const { io, crawler, config, signal } = request;
  const chain = await runSearchChain(searchChain(request, provision), signal);
  const items = chain.items;
  const hits = await Promise.all(
    items.slice(0, topK).map(async (item) => {
      try {
        const resolved = await resolveFetch(
          item.url,
          maxChars,
          io,
          crawler,
          config,
          provision,
          signal,
        );
        return { item, page: resolved.page, backend: resolved.backend };
      } catch (error) {
        return { item, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
  return { text: formatResearch(items, hits), count: hits.length, backend: chain.backend };
}
/**
 * Wire the `web` tool onto SyPi with an injected network surface plus the
 * optional Crawl4AI tier (reaped on `session_shutdown`).
 */
export function registerWeb(api, io, crawler = new Crawl4aiManager()) {
  if (typeof api.registerSettingsRow === "function") {
    api.registerSettingsRow({
      id: "extension-web-fetch-backend",
      tab: "tools",
      group: "web access",
      label: "page fetch backend",
      description: "use plain HTTP or the optional browser-backed Crawl4AI tier for JS-heavy pages",
      currentValue: () => webConfig(api.readRegistrationScopedSettings("web")).fetchBackend,
      values: ["plain", "crawl4ai"],
      change: (value, ctx) => {
        if (value === "plain" || value === "crawl4ai") {
          ctx.updateScopedSettings("web", (current) => ({ ...current, fetchBackend: value }));
        }
      },
    });
    api.registerSettingsRow({
      id: "extension-web-search-backend",
      tab: "tools",
      group: "web access",
      label: "search backend",
      description:
        "choose the first search backend; the fallback chain remains available as default",
      currentValue: () => {
        const chain = webConfig(api.readRegistrationScopedSettings("web")).searchChain;
        return chain.length === 1 ? (chain[0] ?? "fallback chain") : "fallback chain";
      },
      values: ["fallback chain", ...SEARCH_BACKEND_NAMES],
      change: (value, ctx) => {
        const nextSearchChain = value === "fallback chain" ? DEFAULT_SEARCH_CHAIN : [value];
        if (value === "fallback chain" || SEARCH_BACKEND_NAMES.includes(value)) {
          ctx.updateScopedSettings("web", (current) => ({
            ...current,
            searchChain: nextSearchChain,
          }));
        }
      },
    });
  }
  api.on("session_shutdown", () => {
    crawler.shutdown();
  });
  api.registerTool({
    ...toolCardRenderers(
      "web",
      genericToolCard({
        // header target: the op plus its url/query, e.g. `fetch example.com`
        target: (args) => {
          const op = strArg(args, "op") ?? "";
          const detail = strArg(args, "url") ?? strArg(args, "query") ?? "";
          return op !== "" && detail !== "" ? `${op} ${detail}` : op || detail;
        },
      }),
    ),
    name: "web",
    label: "Web",
    description:
      "Key-free web access. op:fetch — URL → readability-cleaned markdown " +
      "(HTML + PDF), boilerplate-stripped and length-capped; prefers a site's " +
      "/llms.txt on root fetches and escalates JS-heavy pages to a headless " +
      "browser when available. op:search — ranked results from a chain of " +
      "key-free backends, trying the next one when a backend is blocked or " +
      "empty. op:research — search plus full content for the top hits in one " +
      "call. op:map — a site's URL inventory from its sitemap. Private/internal " +
      "addresses are always refused (SafeHttp guard).",
    parameters,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      // Crawl4AI-tier calls ask before provisioning (venv + browser) inline;
      // single-flight lives in the crawler, so concurrent calls share one
      // decision and install. No default-chain leg triggers this.
      const provisionIfCrawl4ai = async (backendName) => {
        if (backendName !== "crawl4ai") return;
        await crawler.ensureProvisioned(
          (command, args, options) => api.exec(command, args, options),
          (message) => {
            ctx.ui.notify(message, "info");
          },
          async (disclosure) => {
            const accepted = await ctx.ui.confirm(
              "install crawl4ai?",
              "Crawl4AI is optional. It requires:\n- " +
                disclosure.requirements.join("\n- ") +
                `\n\nInstall location: ${disclosure.installDir}\n` +
                "No account or API key is needed. Continue?",
            );
            return accepted ? { disclosure, accepted: true } : undefined;
          },
        );
      };
      const activeIo = io ?? hostWebIo(ctx);
      const config = webConfig(ctx.readScopedSettings("web"));
      try {
        if (params.op === "fetch") {
          if (params.url === undefined || params.url.trim() === "") {
            return fail("op:fetch requires a url");
          }
          const url = params.url.trim();
          const maxChars = clampChars(params.maxChars);
          const ceilingNote = maxCharsCeilingNote(params.maxChars);
          // llms.txt preference: on a root fetch, prefer the curated manifest.
          if (config.fetchBackend === "plain" && params.llmsTxt !== false && isRootUrl(url)) {
            const manifest = await fetchLlmsTxt(url, maxChars, activeIo, signal);
            if (manifest !== undefined) {
              return ok(manifest.markdown + ceilingNote, {
                op: "fetch",
                backend: "plain",
                source: "llms.txt",
                url: manifest.url,
                status: manifest.status,
                contentType: manifest.contentType,
                truncated: manifest.truncated,
              });
            }
          }
          const resolved = await resolveFetch(
            url,
            maxChars,
            activeIo,
            crawler,
            config,
            provisionIfCrawl4ai,
            signal,
          );
          const text =
            resolved.note === undefined
              ? resolved.page.markdown
              : resolved.page.markdown + resolved.note;
          return ok(text + ceilingNote, {
            op: "fetch",
            backend: resolved.backend,
            url: resolved.page.url,
            status: resolved.page.status,
            contentType: resolved.page.contentType,
            truncated: resolved.page.truncated,
            escalated: resolved.escalated,
          });
        }
        if (params.op === "map") {
          if (params.url === undefined || params.url.trim() === "") {
            return fail("op:map requires a url");
          }
          const map = await mapSite(
            params.url.trim(),
            clampMapLimit(params.limit),
            activeIo,
            signal,
          );
          return ok(formatSiteMap(map), {
            op: "map",
            backend: "plain",
            count: map.urls.length,
            source: map.source,
          });
        }
        if (params.op === "research") {
          if (params.query === undefined || params.query.trim() === "") {
            return fail("op:research requires a query");
          }
          const research = await runResearch(
            {
              query: params.query.trim(),
              limit: clampLimit(params.limit),
              config,
              io: activeIo,
              crawler,
              access: await nativeAccess(ctx),
              signal,
            },
            clampTopK(params.topK),
            params.maxChars === undefined ? DEFAULT_RESEARCH_CHARS : clampChars(params.maxChars),
            provisionIfCrawl4ai,
          );
          return ok(research.text + maxCharsCeilingNote(params.maxChars), {
            op: "research",
            backend: research.backend,
            count: research.count,
          });
        }
        if (params.query === undefined || params.query.trim() === "") {
          return fail("op:search requires a query");
        }
        const request = {
          query: params.query.trim(),
          limit: clampLimit(params.limit),
          config,
          io: activeIo,
          crawler,
          access: await nativeAccess(ctx),
          signal,
        };
        const chain = await runSearchChain(searchChain(request, provisionIfCrawl4ai), signal);
        return ok(formatResults(chain.items), {
          op: "search",
          backend: chain.backend,
          count: chain.items.length,
        });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}
export default function (api) {
  registerWeb(api);
}

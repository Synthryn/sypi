/**
 * jardopi-web/search — key-free web search. Default backend scrapes the
 * DuckDuckGo HTML endpoint (no API key, no signup); an optional local SearXNG
 * instance is a config-selected alternative. No keyed providers exist here.
 */
import { baseHeaders } from "./content.ts";
import { decodeEntities } from "./markdown.ts";
import { guardedFetch, type WebIO } from "./ssrf.ts";

export interface SearchItem {
  title: string;
  url: string;
  snippet: string;
}

export const DDG_ENDPOINT = "https://html.duckduckgo.com/html/";

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

function cleanText(html: string): string {
  return decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();
}

/** Decode a DDG result href (`//duckduckgo.com/l/?uddg=…`) to the real URL. */
function resolveDdgHref(href: string): string | undefined {
  const absolute = href.startsWith("//") ? `https:${href}` : href;
  let url: URL;
  try {
    url = new URL(absolute);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.hostname.endsWith("duckduckgo.com")) {
    if (url.pathname.includes("y.js")) return undefined; // ad redirect
    const uddg = url.searchParams.get("uddg");
    return uddg === null ? undefined : uddg;
  }
  return absolute;
}

/** Parse the DuckDuckGo HTML-endpoint markup into ranked results. */
export function parseDdgHtml(html: string, limit: number): SearchItem[] {
  const anchorPattern = /<a\s[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetPattern = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span|td)>/g;
  const snippets: string[] = [];
  for (const match of html.matchAll(snippetPattern)) {
    snippets.push(cleanText(match[1] ?? ""));
  }
  const items: SearchItem[] = [];
  let rank = 0;
  for (const match of html.matchAll(anchorPattern)) {
    const href = /href="([^"]+)"/.exec(match[0])?.[1];
    const snippet = snippets[rank] ?? "";
    rank += 1;
    if (href === undefined) continue;
    const url = resolveDdgHref(decodeEntities(href));
    if (url === undefined) continue; // ad or non-http target
    const title = cleanText(match[1] ?? "");
    if (title === "") continue;
    items.push({ title, url, snippet });
    if (items.length >= limit) break;
  }
  return items;
}

/** Key-free default search: DuckDuckGo HTML endpoint, SSRF-guarded like any fetch. */
export async function ddgSearch(
  query: string,
  limit: number,
  io: WebIO,
  signal?: AbortSignal,
): Promise<SearchItem[]> {
  const target = `${DDG_ENDPOINT}?q=${encodeURIComponent(query)}`;
  const { response } = await guardedFetch(target, io, baseHeaders(), signal);
  if (response.status >= 400) {
    throw new Error(
      `DuckDuckGo returned HTTP ${response.status} — likely rate-limited; retry later`,
    );
  }
  return parseDdgHtml(await response.text(), limit);
}

function asSearchItem(value: unknown): SearchItem | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const url = record["url"];
  const title = record["title"];
  const content = record["content"];
  if (typeof url !== "string" || typeof title !== "string") return undefined;
  return { title, url, snippet: typeof content === "string" ? content : "" };
}

/**
 * Optional local SearXNG backend (config-selected, still key-free). The base
 * URL is user-provided config pointing at their own instance — deliberately
 * NOT SSRF-guarded, since local instances are the normal case and the host
 * comes from the profile, never from the model.
 */
export async function searxngSearch(
  query: string,
  limit: number,
  baseUrl: string,
  io: WebIO,
  signal?: AbortSignal,
): Promise<SearchItem[]> {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const target = new URL("search", base);
  target.searchParams.set("q", query);
  target.searchParams.set("format", "json");
  const init: Parameters<WebIO["transport"]>[1] = {
    method: "GET",
    headers: { ...baseHeaders(), accept: "application/json" },
    redirect: "manual",
  };
  if (signal !== undefined) init.signal = signal;
  const response = await io.transport(target.toString(), init);
  if (response.status >= 400) {
    throw new Error(
      `SearXNG at ${base} returned HTTP ${response.status} (is it running, with the JSON format enabled?)`,
    );
  }
  const parsed: unknown = await response.json();
  const results =
    typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)["results"]
      : undefined;
  if (!Array.isArray(results)) {
    throw new Error(`SearXNG at ${base} returned no results array — enable its JSON output format`);
  }
  const items: SearchItem[] = [];
  for (const entry of results) {
    const item = asSearchItem(entry);
    if (item !== undefined) items.push(item);
    if (items.length >= limit) break;
  }
  return items;
}

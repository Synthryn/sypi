/**
 * sypi-web/search: key-free web search. Every backend here is reachable with
 * no signup and no API key; the scraped endpoints are the ones that have to
 * stand alone, because most model providers offer no native search at all.
 *
 * Two independent indexes are scraped rather than one: the DuckDuckGo HTML and
 * lite endpoints share an index but not a rate-limit surface, and Mojeek runs
 * its own crawler, so a block on one is not a block on all three.
 *
 * The parsers are structural (anchor class, heading shape). A markup change
 * therefore degrades to "this leg found nothing" — a chain miss the caller
 * reports — and never to a wrong result.
 */
import { baseHeaders, MAX_FETCH_BYTES } from "./content.js";
import { decodeEntities } from "./markdown.js";
import { assertPublicTarget } from "./guard.js";
import { CHALLENGE_MARKERS } from "./tiered.js";
export const DDG_ENDPOINT = "https://html.duckduckgo.com/html/";
export const DDG_LITE_ENDPOINT = "https://lite.duckduckgo.com/lite/";
export const MOJEEK_ENDPOINT = "https://www.mojeek.com/search";
/** Crawl4AI-driven SERP: render the DDG HTML endpoint in the browser, parse it. */
export async function crawl4aiSearch(query, limit, io, crawler, signal) {
  const target = new URL(`${DDG_ENDPOINT}?q=${encodeURIComponent(query)}`);
  await assertPublicTarget(target, io.resolve);
  const result = await crawler.crawl(target.toString(), signal);
  if (!result.ok) {
    const detail = result.error === "" ? "" : `: ${result.error}`;
    throw new Error(`crawl4ai search failed${detail}`);
  }
  return parseDdgHtml(result.html, limit);
}
/**
 * Markers that mean the endpoint served a block/challenge page instead of a
 * result list. Only consulted when the parse found ZERO results: a search for
 * the word "captcha" legitimately returns pages containing it, so a marker
 * alongside real results is never treated as a block.
 */
export const SEARCH_BLOCK_MARKERS = [
  ...CHALLENGE_MARKERS,
  "bots use duckduckgo too",
  "unusual traffic",
  "rate limit",
  "too many requests",
];
/** The block marker a zero-result page carries, or undefined when it carries none. */
export function searchBlockReason(html) {
  const lowered = html.toLowerCase();
  return SEARCH_BLOCK_MARKERS.find((marker) => lowered.includes(marker));
}
/** A scrape leg that was refused rather than genuinely empty. */
export class SearchBlockedError extends Error {
  constructor(engine, marker) {
    super(`${engine} served an anti-bot page instead of results (matched "${marker}")`);
  }
}
/** Zero results plus a block marker is a refusal; zero results alone is empty. */
function assertNotBlocked(items, html, engine) {
  if (items.length > 0) return items;
  const marker = searchBlockReason(html);
  if (marker !== undefined) throw new SearchBlockedError(engine, marker);
  return items;
}
function stripTags(html) {
  return html.replace(/<[^>]*>/g, "");
}
function cleanText(html) {
  return decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();
}
/** Decode a DDG result href (`//duckduckgo.com/l/?uddg=…`) to the real URL. */
function resolveDdgHref(href) {
  const absolute = href.startsWith("//") ? `https:${href}` : href;
  let url;
  try {
    url = new URL(absolute);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.hostname.endsWith("duckduckgo.com")) {
    if (url.pathname.includes("y.js")) return undefined; // ad redirect
    const uddg = url.searchParams.get("uddg");
    if (uddg === null) return undefined;
    try {
      const target = new URL(uddg);
      return target.protocol === "http:" || target.protocol === "https:" ? uddg : undefined;
    } catch {
      return undefined;
    }
  }
  return absolute;
}
/**
 * Both DuckDuckGo endpoints rank results as class-marked anchors with a
 * class-marked snippet per rank; only the class names differ. The lite
 * endpoint quotes attributes with apostrophes, so quoting is not assumed.
 */
function parseClassMarkedSerp(html, limit, resultClass, snippetClass) {
  const anchorPattern = new RegExp(
    `<a\\s[^>]*class=["'][^"']*${resultClass}[^"']*["'][^>]*>([\\s\\S]*?)</a>`,
    "g",
  );
  const snippetPattern = new RegExp(
    `class=["'][^"']*${snippetClass}[^"']*["'][^>]*>([\\s\\S]*?)</(?:a|div|span|td)>`,
    "g",
  );
  const snippets = [];
  for (const match of html.matchAll(snippetPattern)) {
    snippets.push(cleanText(match[1] ?? ""));
  }
  const items = [];
  let rank = 0;
  for (const match of html.matchAll(anchorPattern)) {
    const href = /href=["']([^"']+)["']/.exec(match[0])?.[1];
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
export function parseDdgHtml(html, limit) {
  return parseClassMarkedSerp(html, limit, "result__a", "result__snippet");
}
export function parseDdgLiteHtml(html, limit) {
  return parseClassMarkedSerp(html, limit, "result-link", "result-snippet");
}
/**
 * Mojeek ranks each result as a heading-wrapped anchor followed by a snippet
 * paragraph. Anchors outside a heading are navigation, so the heading is the
 * discriminator rather than a class name.
 */
export function parseMojeekHtml(html, limit) {
  const resultPattern = /<h2[^>]*>\s*<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/g;
  const snippetPattern = /<p[^>]*class=["'][^"']*\bs\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/g;
  const snippets = [];
  for (const match of html.matchAll(snippetPattern)) {
    snippets.push(cleanText(match[1] ?? ""));
  }
  const items = [];
  let rank = 0;
  for (const match of html.matchAll(resultPattern)) {
    const snippet = snippets[rank] ?? "";
    rank += 1;
    const href = decodeEntities(match[1] ?? "");
    if (!href.startsWith("http://") && !href.startsWith("https://")) continue;
    const title = cleanText(match[2] ?? "");
    if (title === "") continue;
    items.push({ title, url: href, snippet });
    if (items.length >= limit) break;
  }
  return items;
}
/** GET one keyless SERP through the SafeHttp guard and hand back its body. */
async function fetchSerp(target, engine, io, signal) {
  const response = await io.safeHttpGet({
    url: target,
    headers: baseHeaders(),
    maxBytes: MAX_FETCH_BYTES,
    ...(signal === undefined ? {} : { signal }),
  });
  if (response.status >= 400) {
    throw new Error(
      `${engine} returned HTTP ${response.status} — likely rate-limited; retry later`,
    );
  }
  return new TextDecoder().decode(response.body);
}
/** Key-free default search: DuckDuckGo HTML endpoint, SafeHttp-guarded like any fetch. */
export async function ddgSearch(query, limit, io, signal) {
  const target = `${DDG_ENDPOINT}?q=${encodeURIComponent(query)}`;
  const html = await fetchSerp(target, "DuckDuckGo", io, signal);
  return assertNotBlocked(parseDdgHtml(html, limit), html, "DuckDuckGo");
}
/** Same index as `ddgSearch`, different endpoint — and a different block surface. */
export async function ddgLiteSearch(query, limit, io, signal) {
  const target = `${DDG_LITE_ENDPOINT}?q=${encodeURIComponent(query)}`;
  const html = await fetchSerp(target, "DuckDuckGo lite", io, signal);
  return assertNotBlocked(parseDdgLiteHtml(html, limit), html, "DuckDuckGo lite");
}
/** An independent crawler, so it survives a DuckDuckGo-wide block. */
export async function mojeekSearch(query, limit, io, signal) {
  const target = `${MOJEEK_ENDPOINT}?q=${encodeURIComponent(query)}`;
  const html = await fetchSerp(target, "Mojeek", io, signal);
  return assertNotBlocked(parseMojeekHtml(html, limit), html, "Mojeek");
}
function asSearchItem(value) {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value;
  const url = record["url"];
  const title = record["title"];
  const content = record["content"];
  if (typeof url !== "string" || typeof title !== "string") return undefined;
  return { title, url, snippet: typeof content === "string" ? content : "" };
}
/**
 * Optional local SearXNG backend (config-selected, still key-free). Deliberately
 * NOT SSRF-guarded: the base URL is user-provided config from the profile,
 * never from the model, and local instances are the normal case.
 */
export async function searxngSearch(query, limit, baseUrl, io, signal) {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const target = new URL("search", base);
  target.searchParams.set("q", query);
  target.searchParams.set("format", "json");
  const init = {
    method: "GET",
    headers: { ...baseHeaders(), accept: "application/json" },
    redirect: "manual",
  };
  if (signal !== undefined) init.signal = signal;
  const response = await io.transport(target.toString(), init);
  if (response.status >= 400) {
    throw new Error(searxngHttpError(base, response.status));
  }
  let parsed;
  try {
    parsed = await response.json();
  } catch {
    throw new Error(
      `SearXNG at ${base} did not return JSON — enable its JSON output: in settings.yml ` +
        "add json to search.formats (e.g. search.formats: [html, json]), then restart",
    );
  }
  const results = typeof parsed === "object" && parsed !== null ? parsed["results"] : undefined;
  if (!Array.isArray(results)) {
    throw new Error(
      `SearXNG at ${base} returned no results array — enable its JSON output: in settings.yml ` +
        "add json to search.formats, then restart",
    );
  }
  const items = [];
  for (const entry of results) {
    const item = asSearchItem(entry);
    if (item !== undefined) items.push(item);
    if (items.length >= limit) break;
  }
  return items;
}
/**
 * Map a SearXNG HTTP failure to an actionable error: the JSON API's two config
 * gates are a 403 (json missing from `search.formats` in settings.yml) and a
 * 429 (the limiter's ~4 requests/hour per-IP window while `server.limiter`
 * is on and the request is not HTML). Anything else is a plain availability
 * failure.
 */
export function searxngHttpError(base, status) {
  if (status === 403) {
    return (
      `SearXNG at ${base} returned HTTP 403 — its JSON output is disabled. In settings.yml ` +
      "add json to search.formats (e.g. search.formats: [html, json]), then restart"
    );
  }
  if (status === 429) {
    return (
      `SearXNG at ${base} rate-limited this IP (HTTP 429). The JSON API allows ~4 ` +
      "requests/hour per IP while server.limiter is enabled; for a local single-agent " +
      "instance set server.limiter: false in settings.yml, otherwise wait and retry"
    );
  }
  return `SearXNG at ${base} returned HTTP ${status} — is it running?`;
}

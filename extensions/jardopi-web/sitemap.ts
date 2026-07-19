/**
 * jardopi-web/sitemap — op:map, a URL inventory of a site.
 *
 * Discovers sitemaps (an explicit sitemap URL, `Sitemap:` lines in robots.txt,
 * or the conventional `/sitemap.xml`), fetches them SSRF-guarded, and extracts
 * `<loc>` URLs. One level of `<sitemapindex>` nesting is followed. The result
 * is a bounded, deduped inventory — nothing is fetched beyond the sitemaps
 * themselves, keeping it token- and bandwidth-lean.
 */
import { baseHeaders } from "./content.ts";
import { decodeEntities } from "./markdown.ts";
import { guardedFetch, type WebIO } from "./ssrf.ts";

function isHttpUrl(candidate: string): boolean {
  return candidate.startsWith("http://") || candidate.startsWith("https://");
}

/** Extract `<loc>` URLs and whether the document is a sitemap INDEX. */
export function parseSitemapLocs(xml: string): { locs: string[]; isIndex: boolean } {
  const locs: string[] = [];
  for (const match of xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)) {
    const raw = decodeEntities((match[1] ?? "").trim());
    if (raw !== "" && isHttpUrl(raw)) locs.push(raw);
  }
  return { locs, isIndex: /<sitemapindex[\s>]/i.test(xml) };
}

/** GET a URL through the SSRF guard, returning its text or undefined on any failure. */
async function fetchText(
  url: string,
  io: WebIO,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const { response } = await guardedFetch(url, io, baseHeaders(), signal);
    if (response.status >= 400) return undefined;
    return await response.text();
  } catch {
    return undefined;
  }
}

function looksLikeSitemap(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return lower.endsWith(".xml") || lower.includes("sitemap");
}

/** Ordered, deduped list of sitemap URLs to try for a given input URL. */
async function sitemapCandidates(
  rawUrl: string,
  origin: string,
  io: WebIO,
  signal?: AbortSignal,
): Promise<string[]> {
  if (looksLikeSitemap(rawUrl)) return [rawUrl];
  const candidates: string[] = [];
  const robots = await fetchText(`${origin}/robots.txt`, io, signal);
  if (robots !== undefined) {
    for (const match of robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)) {
      const loc = match[1]?.trim();
      if (loc !== undefined && loc !== "" && isHttpUrl(loc)) candidates.push(loc);
    }
  }
  candidates.push(`${origin}/sitemap.xml`);
  return [...new Set(candidates)];
}

/** Walk one sitemap (following a single level of index nesting) into `out`. */
async function collect(
  sitemapUrl: string,
  io: WebIO,
  out: string[],
  seen: Set<string>,
  limit: number,
  depth: number,
  signal?: AbortSignal,
): Promise<void> {
  if (out.length >= limit || seen.has(sitemapUrl)) return;
  seen.add(sitemapUrl);
  const xml = await fetchText(sitemapUrl, io, signal);
  if (xml === undefined) return;
  const { locs, isIndex } = parseSitemapLocs(xml);
  if (isIndex && depth < 1) {
    for (const child of locs) {
      if (out.length >= limit) break;
      await collect(child, io, out, seen, limit, depth + 1, signal);
    }
    return;
  }
  for (const loc of locs) {
    if (out.length >= limit) break;
    if (seen.has(loc)) continue;
    seen.add(loc);
    out.push(loc);
  }
}

export interface SiteMap {
  urls: string[];
  /** Sitemap(s) the inventory came from, for the details line. */
  source: string;
}

/** Build a bounded URL inventory for a site or sitemap URL. */
export async function mapSite(
  rawUrl: string,
  limit: number,
  io: WebIO,
  signal?: AbortSignal,
): Promise<SiteMap> {
  let origin: string;
  try {
    origin = new URL(rawUrl).origin;
  } catch {
    throw new Error(`op:map needs a valid site or sitemap URL (got "${rawUrl}")`);
  }
  const candidates = await sitemapCandidates(rawUrl, origin, io, signal);
  const seen = new Set<string>();
  const urls: string[] = [];
  const used: string[] = [];
  for (const sitemapUrl of candidates) {
    if (urls.length >= limit) break;
    const before = urls.length;
    await collect(sitemapUrl, io, urls, seen, limit, 0, signal);
    if (urls.length > before) used.push(sitemapUrl);
  }
  return { urls: urls.slice(0, limit), source: used.length === 0 ? "none found" : used.join(", ") };
}

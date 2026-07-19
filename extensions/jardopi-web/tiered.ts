/**
 * jardopi-web/tiered — plain-HTTP-first fetch with headless-browser escalation.
 *
 * The default `plain` tier fetches over plain HTTP; only when the response
 * carries SPA/anti-bot markers (an empty JS shell, a Cloudflare-style
 * challenge) does it escalate to the Crawl4AI headless-browser tier — and only
 * when that tier is already provisioned, so a default fetch never silently
 * kicks off the ~2-3 min install. Domains that needed the browser are
 * remembered under global state (L3: `~/.pi/agent/jardopi/web`, never the
 * repo), so the next fetch on that host escalates directly and skips the wasted
 * plain attempt. This mechanism is reimplemented from its description — no AGPL
 * source was copied.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";
import { fetchPage, type PageResult } from "./content.ts";
import { crawl4aiFetchPage, type Crawl4aiManager } from "./crawl4ai.ts";
import type { WebIO } from "./ssrf.ts";

/** Lowercased substrings that mark a JS-gated or challenge/anti-bot page. */
export const CHALLENGE_MARKERS: readonly string[] = [
  "just a moment",
  "checking your browser",
  "enable javascript",
  "javascript is required",
  "javascript is disabled",
  "requires javascript",
  "please enable js",
  "verify you are human",
  "cf-browser-verification",
  "attention required",
  "captcha",
  "ddos protection",
];

/**
 * An HTML page whose extracted body is shorter than this is treated as an
 * empty SPA shell. Deliberately small so genuinely short articles don't trip
 * it — a real JS shell extracts to (near-)nothing.
 */
export const SPA_EMPTY_SHELL_CHARS = 64;

/** True when a plain-tier page looks JS-rendered or challenge-gated. */
export function looksLikeSpaOrChallenge(page: PageResult): boolean {
  if (page.contentType !== "html") return false;
  const lowered = page.markdown.toLowerCase();
  for (const marker of CHALLENGE_MARKERS) {
    if (lowered.includes(marker)) return true;
  }
  return page.totalChars < SPA_EMPTY_SHELL_CHARS;
}

// ---------------------------------------------------------------------------
// Per-domain "needs browser" memory (global state — never the repo, L3)
// ---------------------------------------------------------------------------

function spaStorePath(): string {
  return join(stateDir("web"), "spa-domains.json");
}

/** Load the remembered SPA-domain set, tolerating a missing/garbage file. */
function loadSpaDomains(): Set<string> {
  let raw: string;
  try {
    raw = readFileSync(spaStorePath(), "utf8");
  } catch {
    return new Set();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
}

function saveSpaDomains(domains: Set<string>): void {
  writeFileSync(spaStorePath(), JSON.stringify([...domains].toSorted()));
}

/** Hostname of a URL, lowercased, or undefined when it does not parse. */
export function domainOf(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Has this domain previously required the headless-browser tier? */
export function isKnownSpaDomain(domain: string): boolean {
  return loadSpaDomains().has(domain);
}

/** Remember that a domain needs the headless-browser tier (idempotent). */
export function rememberSpaDomain(domain: string): void {
  const domains = loadSpaDomains();
  if (domains.has(domain)) return;
  domains.add(domain);
  saveSpaDomains(domains);
}

// ---------------------------------------------------------------------------
// Tiered fetch
// ---------------------------------------------------------------------------

export interface TieredFetchResult {
  page: PageResult;
  backend: "plain" | "crawl4ai";
  /** True when the headless-browser tier rendered the returned page. */
  escalated: boolean;
  /** Appended to the output when SPA markers were seen but no browser existed. */
  note?: string;
}

const NO_BROWSER_NOTE =
  "\n\n[note: this page looks JS-rendered or challenge-gated; the built-in " +
  "plain fetch cannot render it. Enable the headless-browser tier by setting " +
  "web.fetchBackend to crawl4ai in the active profile for full content.]";

/**
 * Fetch a URL plain-first, escalating to the headless-browser tier only when
 * SPA/challenge markers are detected (or the domain is already remembered as
 * needing it) AND that tier is provisioned. Remembers a detected SPA domain
 * regardless, so a later fetch escalates directly once the browser exists.
 */
export async function tieredFetch(
  rawUrl: string,
  maxChars: number,
  io: WebIO,
  crawler: Crawl4aiManager,
  signal?: AbortSignal,
): Promise<TieredFetchResult> {
  const domain = domainOf(rawUrl);
  if (domain !== undefined && crawler.installed && isKnownSpaDomain(domain)) {
    const page = await crawl4aiFetchPage(rawUrl, maxChars, io, crawler, signal);
    return { page, backend: "crawl4ai", escalated: true };
  }

  const plain = await fetchPage(rawUrl, maxChars, io, signal);
  if (!looksLikeSpaOrChallenge(plain)) {
    return { page: plain, backend: "plain", escalated: false };
  }

  if (domain !== undefined) rememberSpaDomain(domain);
  if (crawler.installed) {
    const page = await crawl4aiFetchPage(rawUrl, maxChars, io, crawler, signal);
    return { page, backend: "crawl4ai", escalated: true };
  }
  return { page: plain, backend: "plain", escalated: false, note: NO_BROWSER_NOTE };
}

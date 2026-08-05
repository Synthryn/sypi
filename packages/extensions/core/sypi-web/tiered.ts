/**
 * Plain-HTTP-first fetch with headless-browser escalation. The default
 * `plain` tier fetches over plain HTTP; only on SPA/anti-bot markers does it
 * escalate to the Crawl4AI headless-browser tier, and only when that tier is
 * already provisioned. Domains that needed the browser are remembered under
 * global state so the next fetch escalates directly. Reimplemented from its
 * description; no AGPL source was copied.
 */
import { join } from "node:path";
import {
  extensionStateDir,
  type JsonObject,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import { fetchPage, type PageResult } from "./content.ts";
import { crawl4aiFetchPage, type Crawl4aiManager } from "./crawl4ai.ts";
import type { WebIo } from "./guard.ts";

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
 * it; a real JS shell extracts to (near-)nothing.
 */
export const SPA_EMPTY_SHELL_CHARS = 64;

export function looksLikeSpaOrChallenge(page: PageResult): boolean {
  if (page.contentType !== "html") return false;
  const lowered = page.markdown.toLowerCase();
  for (const marker of CHALLENGE_MARKERS) {
    if (lowered.includes(marker)) return true;
  }
  return page.totalChars < SPA_EMPTY_SHELL_CHARS;
}

// ---------------------------------------------------------------------------
// Per-domain "needs browser" memory (global state, never the repo)
// ---------------------------------------------------------------------------

function spaStorePath(): string {
  return join(extensionStateDir("web"), "spa-domains.json");
}

function parseSpaDomains(state: JsonObject | undefined): Set<string> {
  const domains = state?.["domains"];
  if (!Array.isArray(domains)) return new Set();
  return new Set(domains.filter((entry): entry is string => typeof entry === "string"));
}

export function domainOf(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function isKnownSpaDomain(domain: string): boolean {
  let state: JsonObject | undefined;
  try {
    state = readAtomicStateObject(spaStorePath());
  } catch {
    return false;
  }
  return parseSpaDomains(state).has(domain);
}

/**
 * Read-modify-write under the shared state lock, so two concurrent SPA
 * discoveries (op:research fetches top-k pages via Promise.all) both persist
 * instead of one clobbering the other's write.
 */
export function rememberSpaDomain(domain: string): void {
  updateAtomicStateObject(spaStorePath(), (current) => {
    const domains = parseSpaDomains(current);
    domains.add(domain);
    return { domains: [...domains].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
  });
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
 * SPA/challenge markers are detected AND that tier is provisioned. Remembers
 * a detected SPA domain so a later fetch escalates directly.
 */
export async function tieredFetch(
  rawUrl: string,
  maxChars: number,
  io: WebIo,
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

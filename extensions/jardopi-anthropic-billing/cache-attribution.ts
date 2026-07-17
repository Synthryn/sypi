/**
 * Prompt-cache break attribution (T-188).
 *
 * Every Anthropic request re-places its `cache_control` breakpoint, so a naive
 * request-to-request diff reports a change every turn. This module fingerprints
 * each request's cache-relevant segments — system, tools, and every message
 * SEPARATELY — AFTER stripping `cache_control`, then diffs the fingerprint
 * against the previous turn's to NAME why the cache broke: a tool-list change,
 * a system-prompt change, an in-place history mutation, a compaction, a
 * model/thinking switch, or a plain TTL expiry (structure unchanged but the
 * cached prefix aged out). The dollar impact is read from the provider's real
 * `usage.cache_read`/`cache_write` counts — never estimated.
 *
 * All state is in-memory (L3); nothing is written to disk.
 */
import { createHash } from "node:crypto";

/** The reason a turn's prompt-cache prefix did (or did not) carry over. */
export type CacheCause =
  | "first-turn"
  | "cache-hit"
  | "model-switch"
  | "tool-list-change"
  | "system-change"
  | "history-mutation"
  | "compaction"
  | "ttl-expiry";

/** A one-line human label per cause, for the billing surface. */
export const CAUSE_LABEL: Record<CacheCause, string> = {
  "first-turn": "first turn (nothing to cache yet)",
  "cache-hit": "cache hit",
  "model-switch": "model / thinking switch",
  "tool-list-change": "tool list changed",
  "system-change": "system prompt changed",
  "history-mutation": "history mutated (a past message changed)",
  compaction: "compaction (history collapsed)",
  "ttl-expiry": "cache TTL expired",
};

/** Per-segment digest of a request after `cache_control` is stripped. */
export interface RequestFingerprint {
  model: string;
  thinking: string;
  system: string;
  tools: string;
  /** One hash per message, in order — reveals prefix append vs mutation. */
  messages: string[];
}

/** Provider-reported cache token counts (never estimated). */
export interface CacheUsageInfo {
  cacheReadTokens: number;
  cacheWriteTokens: number;
  inputTokens: number;
}

/** Per-million-token prices used to value the cache read/write. */
export interface CacheCostRates {
  input: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Dollar impact of the cache behavior on this turn. */
export interface CacheDollars {
  /** Money saved by reading cached tokens instead of paying full input. */
  savedUsd: number;
  /** Premium paid to (re)write the cache after this turn's miss. */
  lostUsd: number;
}

/** The raw request slice handed to the tracker each turn. */
export interface AttributionSample {
  model: string;
  thinking: string;
  system: unknown;
  tools: unknown;
  messages: unknown[];
  usage: CacheUsageInfo;
  cost: CacheCostRates;
}

/** The attribution verdict for one turn. */
export interface AttributionResult {
  cause: CacheCause;
  dollars: CacheDollars;
  fingerprint: RequestFingerprint;
}

/**
 * Deterministic JSON with sorted keys, OMITTING every `cache_control` key at
 * any depth. Pi moves that breakpoint each request, so hashing it would flag a
 * false change on every turn — stripping it is what makes the diff meaningful.
 */
function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => key !== "cache_control")
    .toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

/** 16-hex-char sha256 of a value, with `cache_control` stripped first. */
export function segmentHash(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex").slice(0, 16);
}

/** Fingerprint a request's cache-relevant segments (breakpoints stripped). */
export function fingerprintPayload(sample: {
  model: string;
  thinking: string;
  system: unknown;
  tools: unknown;
  messages: unknown[];
}): RequestFingerprint {
  return {
    model: sample.model,
    thinking: sample.thinking,
    system: segmentHash(sample.system ?? null),
    tools: segmentHash(sample.tools ?? null),
    messages: sample.messages.map((message) => segmentHash(message)),
  };
}

/** Length of the shared leading run of two hash arrays. */
function commonPrefixLength(a: readonly string[], b: readonly string[]): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) i += 1;
  return i;
}

/**
 * Name the cache-break cause by diffing two fingerprints, using `usage` only to
 * split a structurally-cacheable prefix into a genuine hit vs a TTL expiry.
 * Priority: model/thinking, then tools, then system, then message history.
 */
export function diffCause(
  previous: RequestFingerprint | undefined,
  current: RequestFingerprint,
  usage: CacheUsageInfo,
): CacheCause {
  if (previous === undefined) return "first-turn";
  if (previous.model !== current.model || previous.thinking !== current.thinking) {
    return "model-switch";
  }
  if (previous.tools !== current.tools) return "tool-list-change";
  if (previous.system !== current.system) return "system-change";

  const shared = commonPrefixLength(previous.messages, current.messages);
  if (shared === previous.messages.length) {
    // The whole previous prefix carried over (identical or pure append), so the
    // prefix is structurally cacheable. Real usage decides whether it hit.
    return usage.cacheReadTokens > 0 ? "cache-hit" : "ttl-expiry";
  }
  // The prefix diverged: fewer messages now means the history was collapsed
  // (compaction); otherwise a past message was edited/reordered in place.
  return current.messages.length < previous.messages.length ? "compaction" : "history-mutation";
}

/**
 * Dollar impact from REAL token counts. Savings = cached-read tokens valued at
 * the (input − cacheRead) price gap; loss = the (cacheWrite − input) premium
 * paid to re-establish the cache after a miss. Prices are per million tokens.
 */
export function cacheDollars(usage: CacheUsageInfo, cost: CacheCostRates): CacheDollars {
  const perToken = 1_000_000;
  const savedUsd = (usage.cacheReadTokens * Math.max(cost.input - cost.cacheRead, 0)) / perToken;
  const lostUsd = (usage.cacheWriteTokens * Math.max(cost.cacheWrite - cost.input, 0)) / perToken;
  return { savedUsd, lostUsd };
}

/**
 * In-memory, per-conversation cache-break tracker (L3 — never persisted). The
 * `key` scopes the previous-fingerprint slot so distinct conversations in one
 * process (e.g. subagents) don't cross-contaminate.
 */
export class CacheAttributionTracker {
  private readonly previous = new Map<string, RequestFingerprint>();

  /** Fingerprint the sample, diff against the last turn, and record the verdict. */
  attribute(key: string, sample: AttributionSample): AttributionResult {
    const fingerprint = fingerprintPayload(sample);
    const cause = diffCause(this.previous.get(key), fingerprint, sample.usage);
    const dollars = cacheDollars(sample.usage, sample.cost);
    this.previous.set(key, fingerprint);
    return { cause, dollars, fingerprint };
  }

  /** Drop all remembered fingerprints (tests / session reset). */
  reset(): void {
    this.previous.clear();
  }
}

/** Data recorded on the session entry the billing UI renders. */
export interface CacheAttributionEntry {
  cause: CacheCause;
  label: string;
  savedUsd: number;
  lostUsd: number;
  model: string;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** Format the attribution as a single billing-UI line (plain, glyph-safe). */
export function formatAttributionLine(entry: CacheAttributionEntry): string {
  const saved = `saved $${entry.savedUsd.toFixed(4)}`;
  const write = `write $${entry.lostUsd.toFixed(4)}`;
  return `cache: ${entry.label} · ${saved} · ${write}`;
}

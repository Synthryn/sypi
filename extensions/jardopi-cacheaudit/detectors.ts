/**
 * jardopi-cacheaudit/detectors — pure, deterministic volatile-pattern detectors.
 *
 * Prompt caching keys on a byte-identical STABLE PREFIX (system prompt + tool
 * definitions + the leading, unchanging conversation messages). A single byte
 * that changes between requests voids every cache breakpoint after it, forcing
 * a cache-write where a cache-read would have been billed. The textbook killers
 * are volatile values a harness bakes into the prefix: an interpolated date, a
 * wall-clock time, a session id, a mode/permission flag, an OS username.
 *
 * These heuristics are ZERO-LLM string/structure scans. `scanText` runs a fixed
 * set of regex detectors over one prefix region; the two structural helpers
 * (`isCanonicalOrder`, `isCanonicalJson`) catch a reordered tool list and a
 * non-canonical JSON key order — the cheap guarantee against reorder-induced
 * cache misses. No Pi imports: the module is a pure function of its input so it
 * unit-tests without a host.
 */

/** How likely a match is to actually void the cache (drives sorting + the passive notice). */
export type Severity = "high" | "medium" | "advisory";

/** The kind of volatile content a text detector matches. */
export type VolatileKind =
  | "iso-date"
  | "clock-time"
  | "unix-timestamp"
  | "uuid"
  | "email"
  | "mode"
  | "identity"
  | "hex-token";

/** A single regex detector: a global pattern plus why a hit is a cache killer. */
export interface Detector {
  kind: VolatileKind;
  severity: Severity;
  /** Global regex (the `g` flag is required — `scanText` loops `exec`). */
  pattern: RegExp;
  /** One clause explaining why the match changes between requests. */
  why: string;
}

/** One volatile-content match inside a scanned region. */
export interface DetectorHit {
  kind: VolatileKind;
  severity: Severity;
  /** The matched text (capped). */
  snippet: string;
  /** Offset of the match within the scanned text. */
  index: number;
  why: string;
}

/** Cap per-detector matches so a pathological input stays bounded. */
const MAX_HITS_PER_DETECTOR = 25;
/** Cap a rendered snippet so one long match cannot blow up the report. */
const SNIPPET_MAX = 80;

/**
 * The detector set, ordered high-to-low confidence. Each pattern is global and
 * anchored on word boundaries to keep precision high — a lint people ignore is
 * worse than no lint. `clock-time` deliberately requires a seconds field, an
 * am/pm marker, or a timezone so a bare `12:30` (or a `file:12:30` column ref)
 * never fires; `unix-timestamp` is scoped to the 2020-2033 second/ms range and
 * refuses longer digit runs (card-like numbers) via the word boundary.
 */
export const DETECTORS: readonly Detector[] = [
  {
    kind: "iso-date",
    severity: "high",
    pattern: /\b\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g,
    why: "an ISO date changes at least daily",
  },
  {
    kind: "clock-time",
    severity: "high",
    pattern: /\b\d{1,2}:[0-5]\d(?::[0-5]\d|\s?[AaPp][Mm]|\s?(?:UTC|GMT|Z|[ECMP][SD]T))\b/g,
    why: "a wall-clock time changes every request",
  },
  {
    kind: "unix-timestamp",
    severity: "high",
    pattern: /\b1[6-9]\d{8}(?:\d{3})?\b/g,
    why: "a unix timestamp changes every request",
  },
  {
    kind: "uuid",
    severity: "high",
    pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    why: "a UUID is a per-session/request id",
  },
  {
    kind: "mode",
    severity: "high",
    pattern:
      /\bmode\s*[:=]\s*["']?(?:tui|json|headless|interactive|rpc|print|stream|plan|acceptedits|bypasspermissions|default|dontask|auto)\b/gi,
    why: "a run mode/permission flag flips between runs",
  },
  {
    kind: "mode",
    severity: "high",
    pattern: /\bthinking[ _-]?(?:level|budget|effort)\s*[:=]/gi,
    why: "the thinking level flips between runs",
  },
  {
    kind: "email",
    severity: "advisory",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    why: "an email address is per-user identity that fragments the cache across users",
  },
  {
    kind: "identity",
    severity: "advisory",
    // A home path embeds the OS username, e.g. /Users/<name> or /home/<name>.
    pattern: /(?:\/Users\/|\/home\/)[A-Za-z0-9._-]+/g,
    why: "an absolute home path embeds the OS username (per-machine)",
  },
  {
    kind: "identity",
    severity: "advisory",
    pattern: /\b(?:username|user['’]s\s+(?:name|email|login))\b/gi,
    why: "a username token is per-user identity",
  },
  {
    kind: "hex-token",
    severity: "advisory",
    pattern: /\b[0-9a-f]{32,}\b/gi,
    why: "a long hex token is often a session id (but may be a stable content hash)",
  },
];

/** Run every detector over `text`, returning each match as a hit. */
export function scanText(text: string): DetectorHit[] {
  const hits: DetectorHit[] = [];
  for (const detector of DETECTORS) {
    detector.pattern.lastIndex = 0;
    let count = 0;
    let match: RegExpExecArray | null = detector.pattern.exec(text);
    while (match !== null && count < MAX_HITS_PER_DETECTOR) {
      const matched = match[0];
      hits.push({
        kind: detector.kind,
        severity: detector.severity,
        snippet: matched.length > SNIPPET_MAX ? `${matched.slice(0, SNIPPET_MAX)}…` : matched,
        index: match.index,
        why: detector.why,
      });
      count += 1;
      // Belt-and-suspenders: every pattern requires >=1 char, but guard anyway.
      if (matched.length === 0) detector.pattern.lastIndex += 1;
      match = detector.pattern.exec(text);
    }
  }
  return hits;
}

/** Is `names` already in a stable canonical (sorted) order? */
export function isCanonicalOrder(names: readonly string[]): boolean {
  const sorted = [...names].toSorted();
  return names.every((name, i) => name === sorted[i]);
}

/** Recursively sort object keys; arrays keep their order (a canonical form). */
export function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).toSorted()) out[key] = canonicalizeJson(record[key]);
    return out;
  }
  return value;
}

/** Does `value` already serialize with a canonical (sorted) key order? */
export function isCanonicalJson(value: unknown): boolean {
  try {
    return JSON.stringify(value) === JSON.stringify(canonicalizeJson(value));
  } catch {
    // Unserializable (circular) — cannot prove instability, so raise no flag.
    return true;
  }
}

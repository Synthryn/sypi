/**
 * sypi-core/usage-ledger — durable accounting for subscription usage windows
 * and provider-reported rate-limit signal. `core/usage` fetches a live snapshot
 * and forgets it in a 60s memory cache; the ledger remembers across restarts, so
 * a long run can be sized against where the window actually stands rather than
 * against one sample. Every entry point takes `now` explicitly — the whole
 * module is about time, so nothing here reads the host clock.
 */
import { join } from "node:path";
import { Type } from "typebox";
import { resolveProfile } from "./profile.ts";
import { stateDir } from "./paths.ts";
import { readJsonState, updateJsonState } from "./state.ts";

/** On-disk shape revision; a mismatch is treated as an unreadable file. */
const LEDGER_VERSION = 1;

/** An observation older than this is reported `stale` rather than as current. */
const DEFAULT_FRESHNESS_MS = 600_000;

/**
 * A reset further out than this is provider garbage or a badly skewed clock —
 * the longest real subscription window is monthly, so a month plus slack is the
 * ceiling. Beyond it the timestamp is dropped and only utilization is kept.
 */
const MAX_PLAUSIBLE_RESET_MS = 32 * 86_400_000;

/**
 * Providers nudge a reported reset by a few seconds within one window. Only a
 * forward move larger than this counts as a new window generation.
 */
const RESET_JITTER_MS = 60_000;

/**
 * With no reported reset, a rollover is inferred from utilization falling this
 * far below the generation peak — these windows only ever climb until they reset.
 */
const ROLLOVER_DROP_POINTS = 10;

const DEFAULT_WARN = 75;
const DEFAULT_CRITICAL = 90;

export type UsageLevel = "ok" | "warn" | "critical";

/** One usage window as the provider reported it, with derived generation state. */
export interface WindowRecord {
  /** Percent consumed at `observedAt`, as reported (not clamped). */
  utilization: number;
  /** Highest utilization seen in the CURRENT generation; survives a dip. */
  peakUtilization: number;
  /** Epoch ms the provider says this window resets; absent when unreported. */
  resetsAt?: number;
  /** Epoch ms this observation was taken. */
  observedAt: number;
  /** Generations completed since the ledger started tracking this window. */
  rollovers: number;
}

/** One rate-limit bucket as the provider's response headers reported it. */
export interface LimitRecord {
  limit?: number;
  remaining?: number;
  /** Epoch ms the bucket refills. */
  resetsAt?: number;
  /** Provider-declared bucket status string, when one is sent. */
  status?: string;
  observedAt: number;
}

export interface ProviderRecord {
  windows: Record<string, WindowRecord>;
  limits: Record<string, LimitRecord>;
  /** Epoch ms until which a `retry-after` told us to back off. */
  blockedUntil?: number;
}

export interface Ledger {
  version: number;
  providers: Record<string, ProviderRecord>;
}

const WINDOW_SCHEMA = Type.Object({
  utilization: Type.Number(),
  peakUtilization: Type.Number(),
  resetsAt: Type.Optional(Type.Number()),
  observedAt: Type.Number(),
  rollovers: Type.Number(),
});

const LIMIT_SCHEMA = Type.Object({
  limit: Type.Optional(Type.Number()),
  remaining: Type.Optional(Type.Number()),
  resetsAt: Type.Optional(Type.Number()),
  status: Type.Optional(Type.String()),
  observedAt: Type.Number(),
});

const PROVIDER_SCHEMA = Type.Object({
  windows: Type.Record(Type.String(), WINDOW_SCHEMA),
  limits: Type.Record(Type.String(), LIMIT_SCHEMA),
  blockedUntil: Type.Optional(Type.Number()),
});

const LEDGER_SCHEMA = Type.Object({
  version: Type.Number(),
  providers: Type.Record(Type.String(), PROVIDER_SCHEMA),
});

const EMPTY_LEDGER: Ledger = { version: LEDGER_VERSION, providers: {} };

/** Singleton state file at `<state>/<domain>.json`. */
export function ledgerPath(): string {
  return join(stateDir("."), "usage-ledger.json");
}

// ── pure accounting ─────────────────────────────────────────────────────────

/** One reading of a named window, as handed in by a provider fetch. */
export interface WindowObservation {
  utilization: number;
  /** Epoch ms; dropped when implausible. */
  resetsAt?: number;
}

function usableUtilization(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/** A reset is usable when it is finite and not absurdly far in the future. */
export function plausibleReset(resetsAt: number | undefined, now: number): number | undefined {
  if (resetsAt === undefined || !Number.isFinite(resetsAt)) return undefined;
  return resetsAt - now > MAX_PLAUSIBLE_RESET_MS ? undefined : resetsAt;
}

/**
 * Decide whether `obs` belongs to a new generation of the window. Keyed off the
 * reported reset time and the utilization fraction, never a provider status
 * string — a status can read "exhausted" on every window of an account while
 * only one is actually the blocker.
 */
function rolledOver(previous: WindowRecord, obs: WindowObservation, now: number): boolean {
  if (previous.resetsAt !== undefined) {
    if (now >= previous.resetsAt) return true;
    const next = plausibleReset(obs.resetsAt, now);
    if (next !== undefined && next - previous.resetsAt > RESET_JITTER_MS) return true;
    return false;
  }
  // No reset time to compare — a monotone window only falls when it resets.
  return obs.utilization < previous.peakUtilization - ROLLOVER_DROP_POINTS;
}

/**
 * Fold one observation into the stored record. Returns the previous record
 * unchanged when the observation is unusable, so a malformed provider payload
 * can never erase good accounting.
 */
export function foldWindow(
  previous: WindowRecord | undefined,
  obs: WindowObservation,
  now: number,
): WindowRecord | undefined {
  if (!usableUtilization(obs.utilization)) return previous;
  const resetsAt = plausibleReset(obs.resetsAt, now);
  const fresh = (rollovers: number): WindowRecord => {
    const record: WindowRecord = {
      utilization: obs.utilization,
      peakUtilization: obs.utilization,
      observedAt: now,
      rollovers,
    };
    if (resetsAt !== undefined) record.resetsAt = resetsAt;
    return record;
  };

  if (previous === undefined) return fresh(0);
  if (rolledOver(previous, obs, now)) return fresh(previous.rollovers + 1);

  const record: WindowRecord = {
    utilization: obs.utilization,
    peakUtilization: Math.max(previous.peakUtilization, obs.utilization),
    observedAt: now,
    rollovers: previous.rollovers,
  };
  // Keep the last known reset when this reading omits one — losing it would
  // silently downgrade rollover detection to the utilization-drop heuristic.
  const carried = resetsAt ?? previous.resetsAt;
  if (carried !== undefined) record.resetsAt = carried;
  return record;
}

export interface Thresholds {
  warn: number;
  critical: number;
}

function levelFor(utilization: number, thresholds: Thresholds): UsageLevel {
  if (utilization >= thresholds.critical) return "critical";
  if (utilization >= thresholds.warn) return "warn";
  return "ok";
}

/** A window rendered for consumers — the storage format never leaves this module. */
export interface WindowStatus {
  provider: string;
  window: string;
  utilization: number;
  peakUtilization: number;
  resetsAt?: number;
  /** Milliseconds until reset, floored at 0; absent when unreported. */
  resetsInMs?: number;
  /** The recorded reset time has passed, so the quota has refilled. */
  expired: boolean;
  /** The observation is older than the freshness budget. */
  stale: boolean;
  rollovers: number;
  level: UsageLevel;
}

export function windowStatus(
  provider: string,
  window: string,
  record: WindowRecord,
  now: number,
  thresholds: Thresholds,
  freshnessMs: number,
): WindowStatus {
  const expired = record.resetsAt !== undefined && now >= record.resetsAt;
  const status: WindowStatus = {
    provider,
    window,
    utilization: record.utilization,
    peakUtilization: record.peakUtilization,
    expired,
    stale: now - record.observedAt > freshnessMs,
    rollovers: record.rollovers,
    // A passed reset means the quota refilled, so the recorded high-water
    // utilization no longer describes headroom; `expired` carries the caveat.
    level: expired ? "ok" : levelFor(record.utilization, thresholds),
  };
  if (record.resetsAt !== undefined) {
    status.resetsAt = record.resetsAt;
    status.resetsInMs = Math.max(0, record.resetsAt - now);
  }
  return status;
}

export interface LimitStatus {
  provider: string;
  scope: string;
  limit?: number;
  remaining?: number;
  /** Remaining as a 0-1 fraction of the limit; absent when either is unknown. */
  remainingFraction?: number;
  status?: string;
  resetsAt?: number;
  resetsInMs?: number;
  expired: boolean;
  stale: boolean;
}

function limitStatus(
  provider: string,
  scope: string,
  record: LimitRecord,
  now: number,
  freshnessMs: number,
): LimitStatus {
  const out: LimitStatus = {
    provider,
    scope,
    expired: record.resetsAt !== undefined && now >= record.resetsAt,
    stale: now - record.observedAt > freshnessMs,
  };
  if (record.limit !== undefined) out.limit = record.limit;
  if (record.remaining !== undefined) out.remaining = record.remaining;
  if (record.status !== undefined) out.status = record.status;
  if (record.limit !== undefined && record.remaining !== undefined && record.limit > 0) {
    out.remainingFraction = Math.max(0, Math.min(1, record.remaining / record.limit));
  }
  if (record.resetsAt !== undefined) {
    out.resetsAt = record.resetsAt;
    out.resetsInMs = Math.max(0, record.resetsAt - now);
  }
  return out;
}

// ── rate-limit headers ──────────────────────────────────────────────────────

export type HeaderSource = Headers | Record<string, string | undefined>;

/**
 * `anthropic-ratelimit-<scope>-<field>`. The scope is greedy so multi-word
 * buckets (`input-tokens`) survive, and unknown suffixes are simply ignored —
 * a new bucket shows up in the ledger without a code change.
 */
const RATELIMIT_HEADER = /^anthropic-ratelimit-(.+)-(limit|remaining|reset|status)$/u;

function headerEntries(source: HeaderSource): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (typeof (source as Headers).forEach === "function") {
    (source as Headers).forEach((value, key) => out.push([key.toLowerCase(), value]));
    return out;
  }
  for (const [key, value] of Object.entries(source as Record<string, string | undefined>)) {
    if (value !== undefined) out.push([key.toLowerCase(), value]);
  }
  return out;
}

/**
 * A reset header is an RFC 3339 timestamp on every provider seen so far, but a
 * bare number is accepted too: large values read as epoch seconds, small ones as
 * a delay from now. Anything else is dropped rather than guessed at.
 */
export function parseResetHeader(raw: string, now: number): number | undefined {
  const numeric = Number(raw);
  if (raw.trim() !== "" && Number.isFinite(numeric)) {
    return numeric > 1e9 ? numeric * 1000 : now + numeric * 1000;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** `retry-after` is delay-seconds or an HTTP date; both resolve to epoch ms. */
export function parseRetryAfter(raw: string, now: number): number | undefined {
  const seconds = Number(raw);
  if (raw.trim() !== "" && Number.isFinite(seconds)) return now + Math.max(0, seconds) * 1000;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export interface ParsedRateLimits {
  limits: Record<string, LimitRecord>;
  /** Epoch ms from `retry-after`, when the response carried one. */
  blockedUntil?: number;
}

/** Extract every rate-limit bucket a response advertised. Pure. */
export function parseRateLimitHeaders(source: HeaderSource, now: number): ParsedRateLimits {
  const limits: Record<string, LimitRecord> = {};
  const result: ParsedRateLimits = { limits };
  for (const [key, value] of headerEntries(source)) {
    if (key === "retry-after") {
      const until = parseRetryAfter(value, now);
      if (until !== undefined) result.blockedUntil = until;
      continue;
    }
    const match = RATELIMIT_HEADER.exec(key);
    const scope = match?.[1];
    const field = match?.[2];
    if (scope === undefined || field === undefined) continue;
    const record = limits[scope] ?? { observedAt: now };
    const numeric = Number(value);
    if (field === "status") {
      record.status = value;
    } else if (field === "reset") {
      const at = plausibleReset(parseResetHeader(value, now), now);
      if (at !== undefined) record.resetsAt = at;
    } else if (Number.isFinite(numeric)) {
      if (field === "limit") record.limit = numeric;
      else record.remaining = numeric;
    }
    limits[scope] = record;
  }
  return result;
}

// ── configuration (profile kernel, per-AC4) ─────────────────────────────────

export interface LedgerConfig {
  /** Windows to surface; empty tracks and reports every window seen. */
  windows: string[];
  warn: number;
  critical: number;
  freshnessMs: number;
}

export const DEFAULT_LEDGER_CONFIG: LedgerConfig = {
  windows: [],
  warn: DEFAULT_WARN,
  critical: DEFAULT_CRITICAL,
  freshnessMs: DEFAULT_FRESHNESS_MS,
};

function numberOr(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

/**
 * Coerce a raw profile block per key, so one bad field takes its own default
 * instead of discarding the rest. Never throws on any input shape.
 */
export function resolveLedgerConfig(raw: unknown): LedgerConfig {
  if (typeof raw !== "object" || raw === null) return DEFAULT_LEDGER_CONFIG;
  const block = raw as Record<string, unknown>;
  const windows = block["windows"];
  return {
    windows: Array.isArray(windows)
      ? windows.filter((w): w is string => typeof w === "string")
      : [],
    warn: numberOr(block["warn"], DEFAULT_WARN),
    critical: numberOr(block["critical"], DEFAULT_CRITICAL),
    freshnessMs: numberOr(block["freshnessMs"], DEFAULT_FRESHNESS_MS),
  };
}

/**
 * Tunables come from the active profile's `usageLedger` block — the profile
 * kernel is the config surface; this domain owns no config file of its own.
 */
export function readLedgerConfig(cwd?: string, projectTrusted = false): LedgerConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return resolveLedgerConfig(profile?.usageLedger);
}

// ── persistence ─────────────────────────────────────────────────────────────

/** Whole ledger as stored. A version mismatch reads as empty, never as garbage. */
export function readLedger(onCorrupt?: (message: string) => void): Ledger {
  const options = onCorrupt === undefined ? undefined : { onCorrupt, label: "usage-ledger.json" };
  const stored = readJsonState(ledgerPath(), LEDGER_SCHEMA, EMPTY_LEDGER, options);
  return stored.version === LEDGER_VERSION ? stored : EMPTY_LEDGER;
}

function providerOf(ledger: Ledger, provider: string): ProviderRecord {
  return ledger.providers[provider] ?? { windows: {}, limits: {} };
}

/**
 * Fold a provider's usage-window reading into the ledger under the write lock,
 * so two agents observing the same account cannot lose each other's rollovers.
 */
export function recordWindows(
  provider: string,
  observations: Readonly<Record<string, WindowObservation>>,
  now: number,
): void {
  updateJsonState(ledgerPath(), LEDGER_SCHEMA, EMPTY_LEDGER, (current) => {
    const ledger: Ledger =
      current.version === LEDGER_VERSION ? current : { version: LEDGER_VERSION, providers: {} };
    const record = providerOf(ledger, provider);
    const windows = { ...record.windows };
    for (const [name, obs] of Object.entries(observations)) {
      const folded = foldWindow(windows[name], obs, now);
      if (folded !== undefined) windows[name] = folded;
    }
    return {
      ...ledger,
      providers: { ...ledger.providers, [provider]: { ...record, windows } },
    };
  });
}

/** Fold a response's rate-limit headers into the ledger (AC: provider-reported signal). */
export function recordRateLimits(provider: string, source: HeaderSource, now: number): void {
  const parsed = parseRateLimitHeaders(source, now);
  if (Object.keys(parsed.limits).length === 0 && parsed.blockedUntil === undefined) return;
  updateJsonState(ledgerPath(), LEDGER_SCHEMA, EMPTY_LEDGER, (current) => {
    const ledger: Ledger =
      current.version === LEDGER_VERSION ? current : { version: LEDGER_VERSION, providers: {} };
    const record = providerOf(ledger, provider);
    const next: ProviderRecord = {
      windows: record.windows,
      limits: { ...record.limits, ...parsed.limits },
    };
    // A live back-off always wins; an older one is kept only while unexpired.
    const carried =
      record.blockedUntil !== undefined && record.blockedUntil > now
        ? record.blockedUntil
        : undefined;
    const blockedUntil = parsed.blockedUntil ?? carried;
    if (blockedUntil !== undefined) next.blockedUntil = blockedUntil;
    return { ...ledger, providers: { ...ledger.providers, [provider]: next } };
  });
}

// ── read API (AC: stable, storage-format-agnostic) ──────────────────────────

export interface LedgerSnapshot {
  provider: string;
  windows: WindowStatus[];
  limits: LimitStatus[];
  /** Worst live window — the one number a status surface shows. */
  peak?: WindowStatus;
  /** Epoch ms until which the provider told us to back off. */
  blockedUntil?: number;
  blocked: boolean;
}

export interface SnapshotOptions {
  /** Defaults to the profile's `usageLedger` block. */
  config?: LedgerConfig;
  /** Pre-read ledger, so a caller snapshotting many providers reads disk once. */
  ledger?: Ledger;
  cwd?: string;
  /** Host-confirmed trust gate for a project profile layer. */
  projectTrusted?: boolean;
}

function worstWindow(windows: readonly WindowStatus[]): WindowStatus | undefined {
  let peak: WindowStatus | undefined;
  for (const window of windows) {
    if (window.expired) continue; // a refilled window is not the constraint
    if (peak === undefined || window.utilization > peak.utilization) peak = window;
  }
  return peak;
}

/**
 * Everything a consumer needs about one provider, derived at read time from
 * `now`. Consumers depend on this shape, never on the file on disk.
 */
export function ledgerSnapshot(
  provider: string,
  now: number,
  options?: SnapshotOptions,
): LedgerSnapshot {
  const config = options?.config ?? readLedgerConfig(options?.cwd, options?.projectTrusted);
  const ledger = options?.ledger ?? readLedger();
  const record = ledger.providers[provider];
  const thresholds: Thresholds = { warn: config.warn, critical: config.critical };
  const selected = new Set(config.windows);

  const windows: WindowStatus[] = [];
  for (const [name, stored] of Object.entries(record?.windows ?? {})) {
    if (selected.size > 0 && !selected.has(name)) continue;
    windows.push(windowStatus(provider, name, stored, now, thresholds, config.freshnessMs));
  }
  const limits = Object.entries(record?.limits ?? {}).map(([scope, stored]) =>
    limitStatus(provider, scope, stored, now, config.freshnessMs),
  );

  const snapshot: LedgerSnapshot = {
    provider,
    windows,
    limits,
    blocked: record?.blockedUntil !== undefined && record.blockedUntil > now,
  };
  const peak = worstWindow(windows);
  if (peak !== undefined) snapshot.peak = peak;
  if (record?.blockedUntil !== undefined) snapshot.blockedUntil = record.blockedUntil;
  return snapshot;
}

/** Every provider the ledger has ever recorded, in insertion order. */
export function ledgerProviders(ledger?: Ledger): string[] {
  return Object.keys((ledger ?? readLedger()).providers);
}

/**
 * sypi-core/usage — subscription usage windows per provider, cached ~60s.
 * Anthropic's endpoint is confirmed; other providers return undefined and
 * consumers (statusline) simply omit the row.
 */
import { readFileSync } from "node:fs";
import { authPath } from "./paths.ts";
import { recordRateLimits, recordWindows, type WindowObservation } from "./usage-ledger.ts";

export interface UsageWindow {
  /** 0-100. */
  utilization: number;
  /** ISO timestamp when the window resets, when the provider reports it. */
  resetsAt?: string;
}

export interface ProviderUsage {
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
  fetchedAt: number;
}

export interface UsageOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Override the OAuth access token (default: read Pi's auth.json). */
  accessToken?: string;
  /** Abort the usage request after this many ms (default 5000). */
  timeoutMs?: number;
}

const CACHE_TTL_MS = 60_000;
/** Abort a usage request after this long so a hung endpoint can't stall the turn. */
const FETCH_TIMEOUT_MS = 5_000;
/** After a failed fetch, suppress re-fetching for this long so a hung/erroring endpoint is not hit every turn. */
const NEGATIVE_CACHE_TTL_MS = 30_000;
const cache = new Map<string, ProviderUsage>();
/** provider → timestamp of the last failed fetch (negative cache). */
const failures = new Map<string, number>();

/** Drop all cached usage (tests). */
export function clearUsageCache(): void {
  cache.clear();
  failures.clear();
}

export function readAccessToken(provider: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(authPath(), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const entry: unknown = (parsed as Record<string, unknown>)[provider];
    if (typeof entry !== "object" || entry === null) return undefined;
    const access: unknown = (entry as Record<string, unknown>)["access"];
    return typeof access === "string" && access !== "" ? access : undefined;
  } catch {
    return undefined;
  }
}

function asWindow(value: unknown): UsageWindow | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const utilization = record["utilization"];
  if (typeof utilization !== "number") return undefined;
  const resetsAt = record["resets_at"];
  return typeof resetsAt === "string" ? { utilization, resetsAt } : { utilization };
}

async function fetchAnthropicUsage(
  token: string,
  fetchImpl: typeof fetch,
  now: () => number,
  timeoutMs: number,
): Promise<ProviderUsage | undefined> {
  const response = await fetchImpl("https://api.anthropic.com/api/oauth/usage", {
    headers: {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  // Headers carry the rate-limit signal even on a rejection — a 429's is the
  // most useful of all, so the ledger is fed before the status check.
  persistRateLimits("anthropic", response.headers, now());
  if (!response.ok) return undefined;
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const fiveHour = asWindow(record["five_hour"]);
  const sevenDay = asWindow(record["seven_day"]);
  const usage: ProviderUsage = { fetchedAt: now() };
  if (fiveHour !== undefined) usage.fiveHour = fiveHour;
  if (sevenDay !== undefined) usage.sevenDay = sevenDay;
  return usage;
}

/**
 * Ledger writes are observability, never the point of the call — a failed write
 * (read-only home, contended lock) must not turn a good usage fetch into a miss.
 */
function persistRateLimits(provider: string, headers: Headers, at: number): void {
  try {
    recordRateLimits(provider, headers, at);
  } catch {
    // unwritable ledger — the live value still stands
  }
}

function persistWindows(provider: string, usage: ProviderUsage, at: number): void {
  const observations: Record<string, WindowObservation> = {};
  const add = (name: string, window: UsageWindow | undefined): void => {
    if (window === undefined) return;
    const parsed = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
    observations[name] = Number.isFinite(parsed)
      ? { utilization: window.utilization, resetsAt: parsed }
      : { utilization: window.utilization };
  };
  add("fiveHour", usage.fiveHour);
  add("sevenDay", usage.sevenDay);
  if (Object.keys(observations).length === 0) return;
  try {
    recordWindows(provider, observations, at);
  } catch {
    // unwritable ledger — the live value still stands
  }
}

/**
 * Usage windows for a provider, cached ~60s. Returns undefined when the
 * provider is not authed, has no known usage endpoint, or the request fails.
 */
export async function getUsage(
  provider: string,
  options?: UsageOptions,
): Promise<ProviderUsage | undefined> {
  const now = options?.now ?? Date.now;
  const cached = cache.get(provider);
  if (cached !== undefined && now() - cached.fetchedAt < CACHE_TTL_MS) return cached;

  // A recent failure is negatively cached: fail soft with the last good value
  // (or undefined) rather than re-hitting a hung/erroring endpoint every turn.
  const failedAt = failures.get(provider);
  if (failedAt !== undefined && now() - failedAt < NEGATIVE_CACHE_TTL_MS) return cached;

  const token = options?.accessToken ?? readAccessToken(provider);
  if (token === undefined) return undefined;

  let usage: ProviderUsage | undefined;
  try {
    if (provider === "anthropic") {
      usage = await fetchAnthropicUsage(
        token,
        options?.fetchImpl ?? fetch,
        now,
        options?.timeoutMs ?? FETCH_TIMEOUT_MS,
      );
    }
  } catch {
    usage = undefined;
  }

  if (usage !== undefined) {
    cache.set(provider, usage);
    failures.delete(provider);
    persistWindows(provider, usage, usage.fetchedAt);
    return usage;
  }
  // Timeout / network error / non-ok / unknown provider: record the failure for
  // the negative cache and fail soft with the last good value (or undefined).
  failures.set(provider, now());
  return cache.get(provider);
}

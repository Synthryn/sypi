/**
 * jardopi-core/usage — subscription usage windows per provider, cached ~60s.
 *
 * Anthropic's endpoint is confirmed (`GET /api/oauth/usage` with the OAuth
 * access token). Other providers return undefined until their endpoints are
 * discovered — consumers (statusline) simply omit the row.
 */
import { readFileSync } from "node:fs";
import { authPath } from "./paths.ts";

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

/** Read a provider's OAuth access token from Pi's auth.json. */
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
    // openai / xai: no public usage endpoint mapped yet — extend here.
  } catch {
    usage = undefined;
  }

  if (usage !== undefined) {
    cache.set(provider, usage);
    failures.delete(provider);
    return usage;
  }
  // Timeout / network error / non-ok / unknown provider: record the failure for
  // the negative cache and fail soft with the last good value (or undefined).
  failures.set(provider, now());
  return cache.get(provider);
}

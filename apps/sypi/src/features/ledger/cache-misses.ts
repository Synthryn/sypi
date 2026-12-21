/**
 * Why a call missed the cache, from what the stats observe of the session's calls before it:
 * `first` no earlier call, `model` another model or provider than the call before, `ttl` the call
 * before finished longer ago than a cache is kept, `prefix` anything else (the start of the request changed).
 */
export type MissReason = "first" | "model" | "ttl" | "prefix";

export interface CacheMiss {
  readonly reason: MissReason;
  readonly count: number;
}

/** How long a provider keeps a cached prefix, as the shortest common lifetime. */
export const CACHE_TTL_MS = 5 * 60_000;

/** A call counts as a miss when less than this share of its input came from the cache. */
const MISS_BELOW = 0.5;

export interface MissCall {
  /** `<session>:<call>`; a key without a colon stands alone. */
  readonly key: string;
  readonly day: string;
  readonly model: string;
  readonly provider: string;
  readonly finishedAt: number;
  readonly input: number;
  /** `null` when the provider reported no cache figure. */
  readonly cached: number | null;
}

/** Counts each model's misses dated `since` on by reason; `calls` come oldest first. */
export function cacheMisses(
  calls: readonly MissCall[],
  since: string,
): Map<string, Map<MissReason, number>> {
  const last = new Map<string, MissCall>();
  const found = new Map<string, Map<MissReason, number>>();
  for (const call of calls) {
    const session = call.key.includes(":") ? call.key.slice(0, call.key.indexOf(":")) : call.key;
    const before = last.get(session);
    last.set(session, call);
    if (call.day < since || call.cached === null || call.input === 0) continue;
    if (call.cached >= call.input * MISS_BELOW) continue;
    const reason: MissReason =
      before === undefined
        ? "first"
        : before.model !== call.model || before.provider !== call.provider
          ? "model"
          : call.finishedAt - before.finishedAt > CACHE_TTL_MS
            ? "ttl"
            : "prefix";
    const counts = found.get(call.model) ?? new Map<MissReason, number>();
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
    found.set(call.model, counts);
  }
  return found;
}

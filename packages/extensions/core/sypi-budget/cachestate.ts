/**
 * Cache state, told to the user as it actually is.
 *
 * The provider reports two numbers per turn — tokens read from the cache and
 * tokens written into it — and those two numbers alone cannot tell a rewrite
 * apart from an expiry: both look like "read nothing, wrote everything". What
 * separates them is whether the prefix changed, which this domain already knows
 * from its own fingerprint diff. So classification takes the usage numbers AND
 * the observed cause, and only then can say `stale` (nothing changed, the entry
 * simply aged out) rather than blaming the user for a rewrite they did not
 * trigger.
 *
 * Every provider that caches reports the same two quantities under its own
 * names, so nothing here is provider-specific; a provider reporting neither
 * lands in `uncached`, which is also the truth.
 */
import { type InvalidationId, invalidationEvent } from "./invalidation.ts";

export type CacheState = "hit" | "partial" | "miss" | "stale" | "reset" | "uncached";

/** One turn's cache accounting, as the provider reported it. */
export interface CacheTurn {
  /** Tokens served from the cache. */
  readonly read: number;
  /** Tokens written into the cache. */
  readonly write: number;
  /** Tokens billed at full input price. */
  readonly uncachedInput: number;
  /** The prefix-invalidation event observed for this turn, if any. */
  readonly cause: InvalidationId | undefined;
  /** False on a session's first request — nothing could have been cached yet. */
  readonly hadEntry: boolean;
}

export interface CacheVerdict {
  readonly state: CacheState;
  /** Lowercase, no terminal period. */
  readonly label: string;
  readonly detail: string;
  /** Stated whenever something is worth doing about it. */
  readonly remedy: string | undefined;
  readonly read: number;
  readonly write: number;
}

function compact(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
}

/**
 * Name this turn's cache state. Order matters: nothing cached beats everything,
 * a known cause beats an unexplained rewrite, and a read beats a write, because
 * a steady conversation writes its new tail on every otherwise perfect turn.
 */
export function classifyCache(turn: CacheTurn): CacheVerdict {
  const { read, write, cause, hadEntry } = turn;
  const sizes = `read ${compact(read)}, wrote ${compact(write)}`;

  if (read <= 0 && write <= 0) {
    return {
      state: "uncached",
      label: "not cached",
      detail: `nothing was cached this turn, ${compact(turn.uncachedInput)} tokens billed at full input price`,
      remedy: invalidationEvent("below-cache-minimum").mitigation,
      read,
      write,
    };
  }

  if (read <= 0 && write > 0) {
    if (!hadEntry) {
      return {
        state: "miss",
        label: "first write",
        detail: `no entry existed yet, wrote ${compact(write)} tokens`,
        remedy: undefined,
        read,
        write,
      };
    }
    if (cause === undefined) {
      const event = invalidationEvent("ttl-expiry");
      return {
        state: "stale",
        label: "expired",
        detail: `nothing changed, the entry aged out and ${compact(write)} tokens were rewritten`,
        remedy: event.mitigation,
        read,
        write,
      };
    }
    const event = invalidationEvent(cause);
    return {
      state: "reset",
      label: event.label,
      detail: `${event.trigger}, rewriting ${compact(write)} tokens`,
      remedy: event.mitigation,
      read,
      write,
    };
  }

  if (write > 0) {
    return {
      state: "partial",
      label: "partial hit",
      detail: `${sizes} - the sealed prefix matched and the new tail was written`,
      remedy: undefined,
      read,
      write,
    };
  }

  return {
    state: "hit",
    label: "hit",
    detail: `${sizes} - the whole prefix matched`,
    remedy: undefined,
    read,
    write,
  };
}

/** States worth interrupting for: a hit is what should happen, and says nothing. */
const NOTABLE: ReadonlySet<CacheState> = new Set(["miss", "stale", "reset", "uncached"]);

export function isNotable(state: CacheState): boolean {
  return NOTABLE.has(state);
}

/** One-line receipt: what the cache did, and what to do when a user can act. */
export function formatCacheVerdict(verdict: CacheVerdict): string {
  const remedy = verdict.remedy === undefined ? "" : ` - ${verdict.remedy}`;
  return `cache: ${verdict.label} - ${verdict.detail}${remedy}`;
}

/** Running per-state tally, so the board can report the session and not just the turn. */
export class CacheHistory {
  private readonly counts = new Map<CacheState, number>();
  private readonly turns: CacheVerdict[] = [];
  private readonly cap: number;

  constructor(cap = 50) {
    this.cap = Math.max(1, cap);
  }

  record(verdict: CacheVerdict): void {
    this.counts.set(verdict.state, (this.counts.get(verdict.state) ?? 0) + 1);
    this.turns.unshift(verdict);
    if (this.turns.length > this.cap) this.turns.pop();
  }

  /** Most recent first. */
  recent(): readonly CacheVerdict[] {
    return this.turns;
  }

  count(state: CacheState): number {
    return this.counts.get(state) ?? 0;
  }

  total(): number {
    let sum = 0;
    for (const value of this.counts.values()) sum += value;
    return sum;
  }

  /** Tokens read from the cache over tokens read plus written, or undefined when idle. */
  hitRate(): number | undefined {
    let read = 0;
    let write = 0;
    for (const turn of this.turns) {
      read += turn.read;
      write += turn.write;
    }
    return read + write <= 0 ? undefined : read / (read + write);
  }

  reset(): void {
    this.counts.clear();
    this.turns.length = 0;
  }

  /** Session roll-up: hit rate plus every state that actually occurred. */
  summary(): string {
    const total = this.total();
    if (total === 0) return "no turns measured yet";
    const rate = this.hitRate();
    const states: CacheState[] = ["hit", "partial", "miss", "stale", "reset", "uncached"];
    const seen = states
      .filter((state) => this.count(state) > 0)
      .map((state) => `${this.count(state)} ${state}`)
      .join(" · ");
    const prefix = rate === undefined ? "" : `${(rate * 100).toFixed(0)}% served from cache · `;
    return `${prefix}${seen}`;
  }
}

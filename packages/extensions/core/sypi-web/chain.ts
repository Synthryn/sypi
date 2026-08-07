/**
 * sypi-web/chain: search runs as an ordered chain, not a single backend.
 *
 * The reason is the shape of the problem rather than defensiveness. Provider
 * -native search exists for a minority of providers, and the models this
 * project targets most are in the majority without it, so the keyless scrape
 * legs have to be able to carry a search on their own. Scraped endpoints, in
 * turn, get rate-limited and challenged. One leg is therefore never enough,
 * and the chain is what makes "no key, ever" a workable default instead of an
 * aspiration.
 *
 * Two rules define it:
 *
 *  - A leg that throws AND a leg that returns nothing are both misses. An
 *    endpoint that answers 200 with an empty result list is the normal shape
 *    of a soft block, so treating empty as success would stop the chain at
 *    exactly the leg that failed.
 *  - Every leg missing is an error carrying every reason, never an empty
 *    result. A caller told "no results" cannot tell a genuinely empty query
 *    from three blocked endpoints, and the remedies are opposites.
 */
import type { SearchItem } from "./search.ts";

/** One leg's outcome when it did not produce results. */
export interface ChainMiss {
  backend: string;
  reason: string;
}

export interface ChainResult {
  items: SearchItem[];
  /** The leg that produced the results. */
  backend: string;
  /** Legs tried and missed before it, in order. */
  misses: readonly ChainMiss[];
}

/** Raised when every leg missed; the message names each leg and its reason. */
export class SearchChainError extends Error {
  readonly misses: readonly ChainMiss[];
  constructor(misses: readonly ChainMiss[]) {
    super(
      misses.length === 0
        ? "search found no usable backend — the configured chain is empty"
        : `search failed on every backend — ${misses
            .map((miss) => `${miss.backend}: ${miss.reason}`)
            .join(" · ")}`,
    );
    this.misses = misses;
  }
}

/** Runs one leg; resolves its results, or rejects to record a miss. */
export type ChainLeg = (signal?: AbortSignal) => Promise<SearchItem[]>;

export interface ChainEntry {
  readonly backend: string;
  readonly run: ChainLeg;
}

/**
 * Try each leg in order and return the first that yields results. Aborts are
 * not misses: a cancelled search stops the chain rather than working its way
 * through every remaining backend.
 */
export async function runSearchChain(
  chain: readonly ChainEntry[],
  signal?: AbortSignal,
): Promise<ChainResult> {
  const misses: ChainMiss[] = [];
  // Read through a call: the flag flips during an await, so a narrowed value
  // from the top of the loop would be stale by the time the leg rejects.
  const aborted = (): boolean => signal?.aborted === true;
  for (const entry of chain) {
    if (aborted()) break;
    try {
      const items = await entry.run(signal);
      if (items.length > 0) return { items, backend: entry.backend, misses };
      misses.push({ backend: entry.backend, reason: "no results" });
    } catch (error) {
      if (aborted()) throw error;
      misses.push({
        backend: entry.backend,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  throw new SearchChainError(misses);
}

/** Raised when every leg missed; the message names each leg and its reason. */
export class SearchChainError extends Error {
  misses;
  constructor(misses) {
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
/**
 * Try each leg in order and return the first that yields results. Aborts are
 * not misses: a cancelled search stops the chain rather than working its way
 * through every remaining backend.
 */
export async function runSearchChain(chain, signal) {
  const misses = [];
  // Read through a call: the flag flips during an await, so a narrowed value
  // from the top of the loop would be stale by the time the leg rejects.
  const aborted = () => signal?.aborted === true;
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

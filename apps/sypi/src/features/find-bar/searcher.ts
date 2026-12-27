import type { Segment } from "./corpus.ts";
import { compile, narrows, sameReading, type Matcher, type Query } from "./search.ts";

/** The segments that hold matches, with where each one's first match sits in the whole count. */
export interface Hit {
  readonly segment: Segment;
  /** Matches in this segment. */
  readonly count: number;
  /** Matches before this segment. */
  readonly first: number;
}

export interface Result {
  readonly matcher: Matcher;
  readonly hits: readonly Hit[];
  readonly total: number;
  /** The count stopped at the limit. */
  readonly capped: boolean;
}

interface Seen {
  readonly text: string;
  readonly count: number;
}

/**
 * Counts the matches of a query over segments, remembering the count of every text it scanned:
 * the same text is never scanned twice for one reading, and a query that only extends the last
 * one rescans just the texts that matched it.
 */
export function createSearcher() {
  let last: Query | undefined;
  let limit = 0;
  const seen = new Map<string, Seen>();
  return {
    /** `undefined` when the query is not a valid expression, `"slow"` when it takes too long. */
    run(segments: readonly Segment[], query: Query, most: number): Result | "slow" | undefined {
      const matcher = compile(query, most);
      if (matcher === undefined) return undefined;
      const narrow = last !== undefined && most === limit && narrows(last, query);
      const reuse =
        last !== undefined &&
        most === limit &&
        last.text === query.text &&
        sameReading(last, query);
      const next = new Map<string, Seen>();
      const hits: Hit[] = [];
      let total = 0;
      let capped = false;
      const done = matcher.guard(() => {
        for (const segment of segments) {
          if (total >= most) {
            capped = true;
            break;
          }
          const before = seen.get(segment.id);
          const known = before !== undefined && before.text === segment.text;
          let count: number;
          if (known && reuse) count = before.count;
          else if (known && narrow && before.count === 0) count = 0;
          else count = matcher.ranges(segment.text).length;
          next.set(segment.id, { text: segment.text, count });
          if (count > 0) {
            hits.push({ segment, count, first: total });
            total += count;
          }
        }
      });
      if (!done) {
        last = undefined;
        seen.clear();
        return "slow";
      }
      seen.clear();
      for (const [id, entry] of next) seen.set(id, entry);
      last = query;
      limit = most;
      return { matcher, hits, total: Math.min(total, most), capped: capped || total >= most };
    },
    reset() {
      last = undefined;
      seen.clear();
    },
  };
}

/** The hit holding the `index`-th match, and which of its matches that is. */
export function locate(
  hits: readonly Hit[],
  index: number,
): { readonly hit: Hit; readonly nth: number } | undefined {
  let low = 0;
  let high = hits.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const hit = hits[mid];
    if (hit === undefined) return undefined;
    if (index < hit.first) high = mid - 1;
    else if (index >= hit.first + hit.count) low = mid + 1;
    else return { hit, nth: index - hit.first };
  }
  return undefined;
}

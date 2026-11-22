import type { HistoryEntry, HistoryPage } from "../../runtime/control.ts";

interface Page {
  readonly cursor: string;
  readonly next: string | null;
  /** Dropped once the page is far from the ones being read; the cursor stays to fetch it again. */
  entries?: readonly HistoryEntry[];
}

export interface HistoryRequest {
  /** Page position: 0 is the one next to the live transcript, larger is older. */
  readonly index: number;
  /** Absent only for page 0 before it was ever loaded. */
  readonly cursor?: string;
}

export interface HistoryView {
  /** The retained text, oldest first. */
  readonly entries: readonly HistoryEntry[];
  /** Pages between the retained ones and the live transcript were dropped. */
  readonly gap: boolean;
  /** Nothing older than the oldest retained page exists. */
  readonly atStart: boolean;
}

/**
 * Pages of saved history, numbered from the live end. At most `limit()` neighbouring pages keep
 * their text; the others keep only their cursor, so either direction can fetch them again.
 */
export function createHistoryWindow(limit: () => number) {
  const pages = new Map<number, Page>();
  let first = 0;
  let last = -1;
  return {
    request(direction: "older" | "newer"): HistoryRequest | null {
      if (last < 0) return direction === "older" ? { index: 0 } : null;
      if (direction === "older") {
        const cursor = pages.get(last)?.next;
        return cursor === null || cursor === undefined ? null : { index: last + 1, cursor };
      }
      const cursor = pages.get(first - 1)?.cursor;
      return first === 0 || cursor === undefined ? null : { index: first - 1, cursor };
    },
    accept(index: number, page: HistoryPage): void {
      pages.set(index, { cursor: page.cursor, next: page.next, entries: page.entries });
      const keep = Math.max(1, limit());
      if (last < 0) first = last = index;
      else if (index > last) {
        last = index;
        first = Math.max(first, last - keep + 1);
      } else if (index < first) {
        first = index;
        last = Math.min(last, first + keep - 1);
      }
      for (const [at, held] of pages) if (at < first || at > last) delete held.entries;
    },
    view(): HistoryView {
      const entries: HistoryEntry[] = [];
      for (let at = last; at >= first; at--) entries.push(...(pages.get(at)?.entries ?? []));
      return {
        entries,
        gap: last >= 0 && first > 0,
        atStart: last >= 0 && pages.get(last)?.next === null,
      };
    },
  };
}

export type HistoryWindow = ReturnType<typeof createHistoryWindow>;

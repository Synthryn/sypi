import type { SessionHistoryPage } from "../../../../packages/runtime/src/sessions/history-page.ts";

/** Cursor metadata allows refetch; only three pages retain text. */
export function createHistoryWindow() {
  const pages = new Map<
    number,
    { cursor: string; nextCursor: string | null; entries?: SessionHistoryPage["entries"] }
  >();
  let first = 0;
  let last = -1;
  let view: {
    entries: SessionHistoryPage["entries"];
    includesTail: boolean;
    retainedPages: number;
  } = { entries: [], includesTail: true, retainedPages: 0 };
  return {
    request(direction: "older" | "newer"): { cursor?: string; index: number } | null {
      if (last < 0) return direction === "older" ? { index: 0 } : null;
      const index = direction === "older" ? last + 1 : first - 1;
      if (index < 0) return null;
      const cursor =
        pages.get(index)?.cursor ?? (direction === "older" ? pages.get(last)?.nextCursor : null);
      return cursor ? { cursor, index } : null;
    },
    accept(index: number, page: SessionHistoryPage): void {
      const oldFirst = first;
      const oldLast = last;
      pages.set(index, { cursor: page.cursor, nextCursor: page.nextCursor, entries: page.entries });
      if (last < 0) first = last = index;
      else if (index > last) {
        last = index;
        first = Math.max(first, last - 2);
      } else if (index < first) {
        first = index;
        last = Math.min(last, first + 2);
      }
      for (let i = oldFirst; i <= oldLast; i++) {
        const dropped = pages.get(i);
        if ((i < first || i > last) && dropped) delete dropped.entries;
      }
      if (pages.size > 256) {
        let farthest = index;
        for (const key of pages.keys())
          if (Math.abs(key - index) > Math.abs(farthest - index)) farthest = key;
        pages.delete(farthest);
      }
      const entries: SessionHistoryPage["entries"][number][] = [];
      for (let i = last; i >= first; i--) entries.push(...(pages.get(i)?.entries ?? []));
      view = { entries, includesTail: first === 0, retainedPages: last - first + 1 };
    },
    read() {
      return view;
    },
  };
}

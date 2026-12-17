import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import { sessionTitleKey } from "../../../../../packages/protocol/src/session-catalog.ts";

/** Larger admission sequence first; sequences are decimal strings of any length. */
const recent = (a: LibrarySession, b: LibrarySession): number =>
  b.sequence.length - a.sequence.length || b.sequence.localeCompare(a.sequence);

/** The most recent of `sessions` but the open one: where a first open of the library lands, not on a pinned older one. */
export const latestBut = (sessions: readonly LibrarySession[], open: string | undefined) =>
  sessions.filter((session) => session.id !== open).toSorted(recent)[0];

function sortSessions(
  sessions: readonly LibrarySession[],
  order: LibraryConfig["order"],
  untitled: (session: LibrarySession) => string,
): LibrarySession[] {
  return sessions.toSorted(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (order === "title"
        ? sessionTitleKey(untitled(a)).localeCompare(sessionTitleKey(untitled(b)))
        : recent(a, b)) ||
      a.id.localeCompare(b.id),
  );
}

/** Where each forked session came from, by session id; a runtime that cannot say lists none. */
export async function loadForks(
  read: () => Promise<readonly SessionForkLink[]>,
): Promise<ReadonlyMap<string, SessionForkLink>> {
  const links = await read().catch(() => []);
  return new Map(links.map((link) => [link.sessionId, link]));
}

export interface Arranged {
  readonly rows: readonly LibrarySession[];
  /** How many listed ancestors a session has; absent means none. */
  readonly depth: ReadonlyMap<string, number>;
}

/**
 * The sessions in list order; with `forks`, each forked session stands right under the session it
 * was forked from, children in list order. A fork whose parent is not listed (filtered out,
 * archived, gone) stands on its own.
 */
export function arrange(
  sessions: readonly LibrarySession[],
  order: LibraryConfig["order"],
  untitled: (session: LibrarySession) => string,
  forks: ReadonlyMap<string, SessionForkLink> | undefined,
): Arranged {
  const sorted = sortSessions(sessions, order, untitled);
  if (forks === undefined) return { rows: sorted, depth: new Map() };
  const listed = new Set(sorted.map((session) => session.id));
  const children = new Map<string, LibrarySession[]>();
  const roots: LibrarySession[] = [];
  for (const session of sorted) {
    const parent = forks.get(session.id)?.parentSessionId;
    if (parent === undefined || parent === session.id || !listed.has(parent)) roots.push(session);
    else children.set(parent, [...(children.get(parent) ?? []), session]);
  }
  const rows: LibrarySession[] = [];
  const depth = new Map<string, number>();
  const walk = (session: LibrarySession, level: number): void => {
    if (depth.has(session.id)) return;
    depth.set(session.id, level);
    rows.push(session);
    for (const child of children.get(session.id) ?? []) walk(child, level + 1);
  };
  for (const root of roots) walk(root, 0);
  // Forks of each other with no session above them are listed too.
  for (const session of sorted) walk(session, 0);
  return { rows, depth };
}

/**
 * The `[first, end)` slice of a list whose rows are `heights` tall that fits `fit` rows with `at`
 * as its last row, or as far down as the list goes when it runs out above.
 */
export function windowOf(
  heights: readonly number[],
  at: number,
  fit: number,
): readonly [first: number, end: number] {
  let first = at;
  let used = heights[at] ?? 1;
  while (first > 0 && used + (heights[first - 1] ?? 1) <= fit) used += heights[--first] ?? 1;
  let end = at + 1;
  while (end < heights.length && used + (heights[end] ?? 1) <= fit) used += heights[end++] ?? 1;
  return [first, end];
}

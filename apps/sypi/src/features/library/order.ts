import type { LibraryConfig } from "../../config/domains/library.ts";
import type { WorktreeGroup } from "./worktree.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import { sessionTitleKey } from "../../../../../packages/protocol/src/session-catalog.ts";

/** Larger admission sequence first; sequences are decimal strings of any length. */
export const recent = (a: LibrarySession, b: LibrarySession): number =>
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

/** Where each forked session came from, by session id; a failed read lists none. */
export async function loadForks(
  read: () => Promise<readonly SessionForkLink[]>,
): Promise<ReadonlyMap<string, SessionForkLink>> {
  const links = await read().catch(() => []);
  return new Map(links.map((link) => [link.sessionId, link]));
}

export interface Arranged {
  readonly rows: readonly LibrarySession[];
  /** The group header drawn above a session, by session id; present only where a group starts. */
  readonly headers: ReadonlyMap<string, string>;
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
  groupOf?: (session: LibrarySession) => WorktreeGroup,
): Arranged {
  const sorted = sortSessions(sessions, order, untitled);
  if (groupOf === undefined) return { ...arrangeForks(sorted, forks), headers: new Map() };
  const groups = new Map(sorted.map((session) => [session.id, groupOf(session)]));
  const of = (id: string) => groups.get(id) as WorktreeGroup;
  const listed = arrangeForks(sorted, forks, (a, b) => {
    const [one, two] = [of(a), of(b)];
    return one.repository === two.repository && one.worktree === two.worktree;
  });
  return group(listed, (session) => of(session.id));
}

/**
 * Puts each group's sessions together, keeping list order inside a group. Groups follow the list
 * position of their first session, worktrees of one repository adjacent.
 */
function group(
  listed: Omit<Arranged, "headers">,
  groupOf: (session: LibrarySession) => WorktreeGroup,
): Arranged {
  const groups = new Map<string, { label: string; repo: string; rows: LibrarySession[] }>();
  for (const session of listed.rows) {
    const g = groupOf(session);
    const key = `${g.repository}\n${g.worktree}`;
    const entry = groups.get(key) ?? { label: g.label, repo: g.repository, rows: [] };
    entry.rows.push(session);
    groups.set(key, entry);
  }
  const repoFirst = new Map<string, number>();
  [...groups.values()].forEach((entry, at) => {
    if (!repoFirst.has(entry.repo)) repoFirst.set(entry.repo, at);
  });
  const ordered = [...groups.values()].toSorted(
    (a, b) => (repoFirst.get(a.repo) ?? 0) - (repoFirst.get(b.repo) ?? 0),
  );
  const rows: LibrarySession[] = [];
  const headers = new Map<string, string>();
  for (const entry of ordered) {
    const head = entry.rows[0];
    if (head !== undefined) headers.set(head.id, entry.label);
    rows.push(...entry.rows);
  }
  return { rows, depth: listed.depth, headers };
}

function arrangeForks(
  sorted: LibrarySession[],
  forks: ReadonlyMap<string, SessionForkLink> | undefined,
  /** False keeps a fork from standing under a parent that is listed in another group. */
  together: (child: string, parent: string) => boolean = () => true,
): Omit<Arranged, "headers"> {
  if (forks === undefined) return { rows: sorted, depth: new Map() };
  const listed = new Set(sorted.map((session) => session.id));
  const children = new Map<string, LibrarySession[]>();
  const roots: LibrarySession[] = [];
  for (const session of sorted) {
    const parent = forks.get(session.id)?.parentSessionId;
    if (
      parent === undefined ||
      parent === session.id ||
      !listed.has(parent) ||
      !together(session.id, parent)
    )
      roots.push(session);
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

/** Rows drawn per chunk of a long list; the draw window moves a chunk at a time so the scroll offset rarely shifts. */
const CHUNK = 100;

/**
 * The `[first, end)` rows to draw of a list of `total` with `at` selected: a few hundred around it. A full
 * render of thousands of sessions took ~0.5 s a keypress, so only an unbounded list is windowed.
 */
export function drawn(at: number, total: number): readonly [first: number, end: number] {
  const first = Math.max(0, (Math.floor(at / CHUNK) - 1) * CHUNK);
  return [first, Math.min(total, first + 3 * CHUNK)];
}

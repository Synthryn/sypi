import { HANDOFF_MESSAGE_ID } from "../../../../../packages/protocol/src/session-fork.ts";
import type { HandoffConfig } from "../../config/domains/handoff.ts";
import type { ForkConfig } from "../../config/domains/fork.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import type { ClientState } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { fill } from "../../text/template.ts";

const flat = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** The start of `text` on one line, at most `limit` characters. */
export const excerpt = (text: string, limit: number): string =>
  Array.from(flat(text)).slice(0, limit).join("");

export interface PickItem {
  /** The message's id as the runtime names it. */
  readonly id: string;
  readonly label: string;
  /** Who said it. */
  readonly description: string;
}

/**
 * The messages of a session a fork can end at, newest first: what the user wrote and what the
 * assistant answered. A turn that failed, and anything the runtime did not name as a message, is left out.
 */
export function pickItems(state: ClientState, sessionId: string, ui: ForkConfig): PickItem[] {
  const items: PickItem[] = [];
  for (const id of selectMessageIds(state, sessionId)) {
    const message = state.entities.messages[id];
    if (message === undefined || message.failure !== undefined) continue;
    if (!id.startsWith("user-") && !id.startsWith("assistant-")) continue;
    const text = message.blockIds
      .map((blockId) => state.entities.blocks[blockId])
      .flatMap((block) => (block?.kind === "text" ? [block.text] : []))
      .join(" ");
    const label = excerpt(text, ui.excerptChars);
    if (label === "") continue;
    items.push({
      id,
      label,
      description: message.role === "user" ? ui.userRole : ui.assistantRole,
    });
  }
  return items.toReversed();
}

export interface TreeRow {
  readonly session: LibrarySession;
  /** 0 for the session every other one in the family was forked from. */
  readonly depth: number;
  readonly link: SessionForkLink | undefined;
}

/**
 * The family of `currentId`: the session it descends from at the top, then every fork under its
 * parent, oldest first. Sessions the catalogue does not list are not drawn, and neither are their forks.
 */
export function sessionFamily(
  sessions: readonly LibrarySession[],
  links: readonly SessionForkLink[],
  currentId: string,
): TreeRow[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const linkOf = new Map(links.map((link) => [link.sessionId, link]));
  let root = currentId;
  for (const seen = new Set([root]); ;) {
    const parent = linkOf.get(root)?.parentSessionId;
    if (parent === undefined || !byId.has(parent) || seen.has(parent)) break;
    seen.add(parent);
    root = parent;
  }
  const rows: TreeRow[] = [];
  const walk = (id: string, depth: number): void => {
    const session = byId.get(id);
    if (session === undefined || rows.some((row) => row.session.id === id)) return;
    rows.push({ session, depth, link: linkOf.get(id) });
    const children = sessions
      .filter((child) => linkOf.get(child.id)?.parentSessionId === id)
      .toSorted(
        (a, b) => a.sequence.length - b.sequence.length || a.sequence.localeCompare(b.sequence),
      );
    for (const child of children) walk(child.id, depth + 1);
  };
  walk(root, 0);
  return rows;
}

/** The line under a forked or handed-off session: where it came from, in the words of that kind of link. */
export const linkLine = (
  link: SessionForkLink,
  words: { readonly fork: ForkConfig; readonly handoff: HandoffConfig },
): string =>
  fill(link.messageId === HANDOFF_MESSAGE_ID ? words.handoff.handoffFrom : words.fork.forkedFrom, {
    excerpt: link.excerpt,
  });

/** Which sessions of the family the tree lists: all of them, the line through the current one, or only the forks (no handoffs). */
export type TreeFilter = "all" | "path" | "forks";

/** `rows` (the family, in tree order) cut to what `mode` keeps; the current session always stays. */
export function filterFamily(
  rows: readonly TreeRow[],
  currentId: string,
  mode: TreeFilter,
): readonly TreeRow[] {
  if (mode === "all") return rows;
  if (mode === "forks")
    return rows.filter(
      (row) => row.session.id === currentId || row.link?.messageId !== HANDOFF_MESSAGE_ID,
    );
  // The rows come parent before child, so the line is the ancestors of the current row and what follows it deeper.
  const at = rows.findIndex((row) => row.session.id === currentId);
  if (at < 0) return rows;
  const keep = new Set([at]);
  for (let i = at, depth = rows[at]?.depth ?? 0; i-- > 0 && depth > 0;) {
    if ((rows[i]?.depth ?? 0) < depth) {
      keep.add(i);
      depth = rows[i]?.depth ?? 0;
    }
  }
  for (let i = at + 1; i < rows.length && (rows[i]?.depth ?? 0) > (rows[at]?.depth ?? 0); i++)
    keep.add(i);
  return rows.filter((_, i) => keep.has(i));
}

/** The sessions that continue one message: the session it is in, and every fork that ends at it. */
export interface BranchGroup {
  /** The session the forks were made from. */
  readonly parent: string;
  /** The message they end at, as `parent` names it. */
  readonly messageId: string;
  /** `parent` first, then its forks oldest first. */
  readonly members: readonly string[];
}

const compareSequence = (a: string, b: string): number => a.length - b.length || a.localeCompare(b);
const bySequence = (a: LibrarySession, b: LibrarySession): number =>
  compareSequence(a.sequence, b.sequence);

/** Groups of two or more sessions, oldest latest-fork first, from the fork links of the sessions the catalogue lists (handoffs are not branches). */
export function branchGroups(
  sessions: readonly LibrarySession[],
  links: readonly SessionForkLink[],
): BranchGroup[] {
  const known = new Map(sessions.map((session) => [session.id, session]));
  const groups = new Map<string, { parent: string; messageId: string; kids: LibrarySession[] }>();
  for (const link of links) {
    const child = known.get(link.sessionId);
    if (child === undefined || !known.has(link.parentSessionId)) continue;
    if (link.messageId === HANDOFF_MESSAGE_ID) continue;
    const key = `${link.parentSessionId}\0${link.messageId}`;
    const group = groups.get(key) ?? {
      parent: link.parentSessionId,
      messageId: link.messageId,
      kids: [],
    };
    group.kids.push(child);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, kids: group.kids.toSorted(bySequence) }))
    .toSorted((a, b) =>
      compareSequence(a.kids.at(-1)?.sequence ?? "", b.kids.at(-1)?.sequence ?? ""),
    )
    .map((group) => ({
      parent: group.parent,
      messageId: group.messageId,
      members: [group.parent, ...group.kids.map((kid) => kid.id)],
    }));
}

/** The messages of a session a fork can end at, in order: the same rule a fork copies by. */
const forkableIds = (state: ClientState, sessionId: string): readonly string[] =>
  selectMessageIds(state, sessionId).filter(
    (id) => id.startsWith("user-") || id.startsWith("assistant-"),
  );

/**
 * The message `member` says next after the fork point: its first own message, where the branches
 * differ. A fork copies the parent up to the message, so it sits just after the parent's place of
 * that message; `undefined` while the parent's transcript is not held or `member` has nothing there.
 */
export function divergentMessage(
  state: ClientState,
  group: BranchGroup,
  member: string,
): string | undefined {
  const at = forkableIds(state, group.parent).indexOf(group.messageId);
  return at < 0 ? undefined : forkableIds(state, member)[at + 1];
}

/** `member`'s copy of the fork point message, which a summary of what it left starts after. */
export function pointMessage(
  state: ClientState,
  group: BranchGroup,
  member: string,
): string | undefined {
  const at = forkableIds(state, group.parent).indexOf(group.messageId);
  return at < 0 ? undefined : forkableIds(state, member)[at];
}

export interface BranchPlace {
  readonly group: BranchGroup;
  /** 0-based place of the session among `group.members`. */
  readonly index: number;
  readonly previous: string;
  readonly next: string;
}

const placeIn = (group: BranchGroup, sessionId: string): BranchPlace | undefined => {
  const index = group.members.indexOf(sessionId);
  const size = group.members.length;
  if (index < 0 || size < 2) return undefined;
  return {
    group,
    index,
    previous: group.members[(index + size - 1) % size] ?? sessionId,
    next: group.members[(index + 1) % size] ?? sessionId,
  };
};

/** The place of the message `ids` (a bubble) among the branches that differ at it, if it is where some group diverges. */
export function branchOfMessage(
  state: ClientState,
  groups: readonly BranchGroup[],
  sessionId: string,
  ids: readonly string[],
): BranchPlace | undefined {
  for (const group of groups) {
    const place = placeIn(group, sessionId);
    const here = place === undefined ? undefined : divergentMessage(state, group, sessionId);
    if (place !== undefined && here !== undefined && ids.includes(here)) return place;
  }
  return undefined;
}

/**
 * The branches the previous/next actions move through: the group the session was forked into, else
 * the group of its most recent fork.
 */
export function currentBranch(
  groups: readonly BranchGroup[],
  sessionId: string,
): BranchPlace | undefined {
  const own = groups.find((group) => group.members.indexOf(sessionId) > 0);
  if (own !== undefined) return placeIn(own, sessionId);
  const latest = groups.findLast((group) => group.parent === sessionId);
  return latest === undefined ? undefined : placeIn(latest, sessionId);
}

import { HANDOFF_MESSAGE_ID } from "../../../../../packages/protocol/src/session-fork.ts";
import type { HandoffConfig } from "../../config/domains/handoff.ts";
import type { ForkConfig } from "../../config/domains/fork.ts";
import type { LibrarySession } from "../../runtime/control.ts";
import type { SessionForkLink } from "../../runtime/fork-control.ts";
import type { ClientState } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { fill } from "../session-commands/model.ts";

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

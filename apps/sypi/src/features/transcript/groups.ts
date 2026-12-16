import type { ClientState } from "../../state/client-store.ts";
import { selectMessage, shallowEqualArray } from "../../state/selectors.ts";
import { filesChangedBy } from "./checkpoint-card.tsx";
import { repliesToPackage } from "./package-request.tsx";

/** Message ids drawn as one chat-app bubble: the first is the leader, the rest follow it. */
export interface Group extends ReadonlyArray<string> {
  /** A later piece of a long turn: drawn without its own header, as part of the turn above. */
  readonly continued?: boolean;
  /** The next group is a further piece of this turn: no gap is left below it. */
  readonly continues?: boolean;
}

/**
 * Consecutive assistant messages (text, thinking, tool calls) are one reply to the same request,
 * so they share a bubble and one label. A failed turn, a system line, a message that answers a
 * package request quietly and any user message end the group, and so does the reply holding a turn's
 * last edit: its checkpoint card closes that bubble and what follows is a new reply with its own header. A turn longer than `chunk`
 * messages is cut into pieces of that size so the feed lays out only the pieces in view.
 */
function groupsOf(
  state: ClientState,
  sessionId: string,
  ids: readonly string[],
  merge: boolean,
  chunk: number,
): Group[] {
  // Saved history arrives a message per page row; it is read as it was stored, never regrouped.
  const saved = new Set(state.entities.sessions[sessionId]?.historyIds);
  // The reply that holds each turn's last finished edit; the checkpoint card is drawn after it.
  const closers = new Set<string>();
  let lastEdit: string | undefined;
  for (const id of [...ids, undefined]) {
    const message = id === undefined ? undefined : selectMessage(state, id);
    if (id === undefined || message?.role === "user") {
      if (lastEdit !== undefined) closers.add(lastEdit);
      lastEdit = undefined;
    } else if (message?.role === "assistant" && filesChangedBy(state, message) > 0) lastEdit = id;
  }
  const groups: (string[] & { continued?: boolean; continues?: boolean })[] = [];
  let open: (typeof groups)[number] | undefined;
  let previous: string | undefined;
  for (const id of ids) {
    const message = selectMessage(state, id);
    const joins =
      merge &&
      !saved.has(id) &&
      message?.role === "assistant" &&
      message.failure === undefined &&
      !repliesToPackage(state, id, previous);
    if (joins && open !== undefined && open.length < chunk) open.push(id);
    else if (joins && open !== undefined) {
      open.continues = true;
      open = Object.assign([id], { continued: true });
      groups.push(open);
    } else {
      open = joins ? [id] : undefined;
      groups.push(open ?? [id]);
    }
    if (closers.has(id)) open = undefined;
    previous = id;
  }
  return groups;
}

const sameGroup = (a: Group, b: Group): boolean =>
  a.continued === b.continued && a.continues === b.continues && shallowEqualArray(a, b);

const sameGroups = (a: readonly Group[], b: readonly Group[]): boolean =>
  a === b || (a.length === b.length && a.every((group, at) => sameGroup(group, b[at] ?? [])));

/** A selector over the session's groups; recomputed only when its messages change, never per streamed delta. */
export function createGrouper(): (
  state: ClientState,
  sessionId: string | undefined,
  ids: readonly string[],
  merge: boolean,
  chunk: number,
) => readonly Group[] {
  let seen:
    | { ids: readonly string[]; messages: unknown; calls: unknown; merge: boolean; chunk: number }
    | undefined;
  let held: readonly Group[] = [];
  return (state, sessionId, ids, merge, chunk) => {
    const messages = state.entities.messages;
    const calls = state.entities.toolCalls;
    if (
      seen?.ids === ids &&
      seen.messages === messages &&
      seen.calls === calls &&
      seen.merge === merge &&
      seen.chunk === chunk
    )
      return held;
    seen = { ids, messages, calls, merge, chunk };
    const next = groupsOf(state, sessionId ?? "", ids, merge, chunk);
    // Unchanged groups keep their identity so their rows are not drawn again.
    const kept = new Map(held.map((group) => [group[0], group] as const));
    const stable = next.map((group) => {
      const old = kept.get(group[0]);
      return old !== undefined && sameGroup(old, group) ? old : group;
    });
    held = sameGroups(held, stable) ? held : stable;
    return held;
  };
}

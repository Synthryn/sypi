import type { ClientState } from "../../state/client-store.ts";
import { selectMessage, shallowEqualArray } from "../../state/selectors.ts";
import { isPackageReply } from "./package-request.tsx";

/** Message ids drawn as one chat-app bubble: the first is the leader, the rest follow it. */
export type Group = readonly string[];

/**
 * Consecutive assistant messages (text, thinking, tool calls) are one reply to the same request,
 * so they share a bubble and one label. A failed turn, a system line, a message that answers a
 * package request quietly and any user message end the group.
 */
function groupsOf(
  state: ClientState,
  sessionId: string,
  ids: readonly string[],
  merge: boolean,
): Group[] {
  // Saved history arrives a message per page row; it is read as it was stored, never regrouped.
  const saved = new Set(state.entities.sessions[sessionId]?.historyIds);
  const groups: string[][] = [];
  let open: string[] | undefined;
  let previous: string | undefined;
  for (const id of ids) {
    const message = selectMessage(state, id);
    const joins =
      merge &&
      !saved.has(id) &&
      message?.role === "assistant" &&
      message.failure === undefined &&
      !(selectMessage(state, previous ?? "")?.role === "user" && isPackageReply(state, id));
    if (joins && open !== undefined) open.push(id);
    else {
      open = joins ? [id] : undefined;
      groups.push(open ?? [id]);
    }
    previous = id;
  }
  return groups;
}

const sameGroups = (a: readonly Group[], b: readonly Group[]): boolean =>
  a === b ||
  (a.length === b.length && a.every((group, at) => shallowEqualArray(group, b[at] ?? [])));

/** A selector over the session's groups; recomputed only when its messages change, never per streamed delta. */
export function createGrouper(): (
  state: ClientState,
  sessionId: string | undefined,
  ids: readonly string[],
  merge: boolean,
) => readonly Group[] {
  let seen: { ids: readonly string[]; messages: unknown; merge: boolean } | undefined;
  let held: readonly Group[] = [];
  return (state, sessionId, ids, merge) => {
    const messages = state.entities.messages;
    if (seen?.ids === ids && seen.messages === messages && seen.merge === merge) return held;
    seen = { ids, messages, merge };
    const next = groupsOf(state, sessionId ?? "", ids, merge);
    // Unchanged groups keep their identity so their rows are not drawn again.
    const kept = new Map(held.map((group) => [group[0], group] as const));
    const stable = next.map((group) => {
      const old = kept.get(group[0]);
      return old !== undefined && shallowEqualArray(old, group) ? old : group;
    });
    held = sameGroups(held, stable) ? held : stable;
    return held;
  };
}

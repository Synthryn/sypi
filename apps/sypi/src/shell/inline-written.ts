import type { ClientState } from "../state/client-store.ts";
import { selectWaiting } from "../state/selectors.ts";

/**
 * How many of the session's messages, from the start, can no longer change: those go to the
 * terminal's scrollback, in order. It stops at the first one that may still change.
 */
export function finishedCount(s: ClientState, sessionId: string): number {
  const session = s.entities.sessions[sessionId];
  if (session === undefined) return 0;
  const ids = session.messageIds;
  const running = s.entities.runs[session.runIds.at(-1) ?? ""]?.status === "running";
  const reply = running
    ? ids.findLastIndex((id) => s.entities.messages[id]?.role === "assistant")
    : -1;
  for (let at = 0; at < ids.length; at++) {
    const id = ids[at] as string;
    const message = s.entities.messages[id];
    // A held message is a stand-in: the runtime's own copy replaces it.
    if (message === undefined || id.startsWith("held-")) return at;
    if (!running || message.role !== "assistant") continue;
    // The newest reply of a running turn can still grow, and so can a call still open.
    if (at === reply) return at;
    for (const call of message.toolCallIds)
      if (
        s.entities.toolCalls[call]?.status === "running" ||
        selectWaiting(s, { toolCallId: call })
      )
        return at;
  }
  return ids.length;
}

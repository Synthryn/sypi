import type { ClientState } from "../../state/client-store.ts";

/**
 * The conversation as plain text for the normal screen after the app has closed: your messages
 * after `> `, replies as written (thinking left out), each tool call as one `* name` line, and a
 * blank line between turns. Only ASCII markers, so it reads in any terminal. Empty when the
 * session has no messages.
 */
export function transcriptText(state: ClientState): string {
  const session = state.entities.sessions[state.activeSessionId ?? ""];
  if (session === undefined) return "";
  const turns: string[] = [];
  for (const id of session.messageIds) {
    const message = state.entities.messages[id];
    if (message === undefined || message.role === "system") continue;
    const lines: string[] = [];
    const text = message.blockIds
      .map((blockId) => state.entities.blocks[blockId])
      .filter((block) => block?.kind === "text")
      .map((block) => block?.text.trim() ?? "")
      .filter((part) => part !== "")
      .join("\n\n");
    if (text !== "") lines.push(message.role === "user" ? text.replace(/^/gmu, "> ") : text);
    for (const callId of message.toolCallIds) {
      const call = state.entities.toolCalls[callId];
      if (call !== undefined) lines.push(`* ${call.name}`);
    }
    if (lines.length > 0) turns.push(lines.join("\n"));
  }
  return turns.length === 0 ? "" : `${turns.join("\n\n")}\n`;
}

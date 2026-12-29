import { plural } from "../../../../../packages/plugin-sdk/src/text.ts";
import type { ClientState } from "../../state/client-store.ts";

/**
 * The conversation as plain text for the normal screen after the app has closed: your messages
 * after `> `, replies as written (thinking left out), each tool call as one `* name` line, and a
 * blank line between turns. Only ASCII markers, so it reads in any terminal. Only the last `limit`
 * of your messages and what followed them are kept, under a line that says how to get the rest.
 * Messages in `written` are left out: the terminal holds them already. Empty when none are left.
 */
export function transcriptText(
  state: ClientState,
  limit: number,
  written?: ReadonlySet<string>,
): string {
  const session = state.entities.sessions[state.activeSessionId ?? ""];
  if (session === undefined) return "";
  const ids =
    written === undefined
      ? session.messageIds
      : session.messageIds.filter((id) => !written.has(id));
  const asked = ids.filter((id) => state.entities.messages[id]?.role === "user");
  const cut = asked.length - limit;
  const first = cut > 0 ? ids.indexOf(asked[cut] ?? "") : 0;
  const turns: string[] = [];
  if (cut > 0)
    turns.push(
      `(${plural(cut, "earlier turn")} not shown; sypi --continue=${session.id} opens the whole conversation)`,
    );
  for (const id of ids.slice(first)) {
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

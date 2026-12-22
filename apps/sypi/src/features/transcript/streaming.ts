import type { ClientState } from "../../state/client-store.ts";
import { selectMessage } from "../../state/selectors.ts";

export function isStreaming(state: ClientState, messageId: string): boolean {
  const message = selectMessage(state, messageId);
  const session = message === undefined ? undefined : state.entities.sessions[message.sessionId];
  if (session === undefined || session.messageIds.at(-1) !== messageId) return false;
  const run = state.entities.runs[session.runIds.at(-1) ?? ""];
  return run?.status === "running";
}

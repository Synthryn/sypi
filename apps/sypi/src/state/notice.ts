import type { ClientStore } from "./client-store.ts";

let posted = 0;

/**
 * Puts `text` in the active session's transcript as a system message, so something that went
 * wrong where nobody was looking (a palette entry, a key, a command that finished later) is
 * still seen. Does nothing while no session is open.
 */
export function postNotice(client: ClientStore, text: string): void {
  const sessionId = client.get().activeSessionId;
  if (sessionId === undefined) return;
  // Queued runtime events must land first so the cursor is current.
  client.flush();
  const cursor = client.get().entities.sessions[sessionId]?.cursor ?? 0;
  const messageId = `notice-${Date.now()}-${++posted}`;
  client.push(
    { type: "message.started", sessionId, seq: cursor + 1, messageId, role: "system" },
    {
      type: "block.delta",
      sessionId,
      seq: cursor + 2,
      messageId,
      blockId: `${messageId}:text`,
      kind: "text",
      text,
    },
  );
}

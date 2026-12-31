import type { ClientStore } from "./client-store.ts";

/** Puts `text`, which was not sent, into the session's message box, before what is typed there. */
export function keepAsDraft(client: ClientStore, sessionId: string, text: string): void {
  const typed = client.get().ui[sessionId]?.draft ?? "";
  client.setDraft(sessionId, typed === "" ? text : `${text}\n\n${typed}`);
}

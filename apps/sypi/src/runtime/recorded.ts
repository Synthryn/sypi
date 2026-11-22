import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { UiEvent } from "../state/events.ts";
import { failure, type ControlResult, type LibrarySession } from "./control.ts";

/** A stored conversation is read page by page; a runaway cursor must not loop for ever. */
const MAX_PAGES = 1000;

/**
 * Loads a stored session's messages into the client store so opening it from the library shows
 * its transcript. It reads the runtime's recorded conversation text (the same retained evidence
 * the catalogue is built on); it does not restart the session or replay any work.
 */
export async function loadRecordedSession(
  peer: RemoteProfilePeer,
  client: ClientStore,
  current: EventHistoryIdentity,
  session: Pick<LibrarySession, "id" | "title">,
): Promise<ControlResult> {
  const known = client.get().entities.sessions[session.id];
  if (session.id === current.sessionId || (known !== undefined && known.messageIds.length > 0)) {
    return { ok: true };
  }
  const read = peer.pageRecordedMessages?.bind(peer);
  if (read === undefined) return { ok: false, reason: "this runtime cannot read stored sessions" };
  const identity = { ...current, sessionId: session.id };
  try {
    const messages = new Map<string, { role: "user" | "assistant"; text: string }>();
    let selection: { submissionId: string; cursor?: string } | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      const page = await read(identity, selection);
      if (page.status === "unavailable" || page.submissionId === null) {
        if (pages === 0) return { ok: false, reason: "that session has no stored messages" };
        break;
      }
      for (const part of page.messages) {
        const held = messages.get(part.sequence);
        if (held === undefined) {
          const role = part.kind === "user-message" ? "user" : "assistant";
          messages.set(part.sequence, { role, text: part.text });
        } else {
          held.text += part.text;
        }
      }
      if (page.nextCursor === null) break;
      selection = { submissionId: page.submissionId, cursor: page.nextCursor };
    }
    if (messages.size === 0) return { ok: false, reason: "that session has no stored messages" };
    let seq = 0;
    const events: UiEvent[] = [
      { type: "session.opened", sessionId: session.id, seq: ++seq, title: session.title ?? "" },
    ];
    for (const [sequence, message] of messages) {
      const messageId = `${session.id}:${sequence}`;
      events.push(
        {
          type: "message.started",
          sessionId: session.id,
          seq: ++seq,
          messageId,
          role: message.role,
        },
        {
          type: "block.delta",
          sessionId: session.id,
          seq: ++seq,
          messageId,
          blockId: `${messageId}:text`,
          kind: "text",
          text: message.text,
        },
      );
    }
    client.push(...events);
    client.flush();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

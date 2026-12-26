import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { UiEvent } from "../state/events.ts";
import {
  failure,
  type ControlResult,
  type LibrarySession,
  type RecordedControl,
  type StoredMessage,
} from "./control.ts";

/** A stored conversation is read page by page; a runaway cursor must not loop for ever. */
const MAX_PAGES = 1000;

type Read =
  | { readonly ok: true; readonly messages: readonly StoredMessage[] }
  | { readonly ok: false; readonly reason: string };

const NONE = "that session has no stored messages";

/**
 * Reads one admission's stored messages (the latest admission when `submissionId` is absent), a
 * reply that spans pages joined into one message. It reads the runtime's retained evidence only.
 */
async function readStored(
  peer: RemoteProfilePeer,
  identity: EventHistoryIdentity,
  submissionId?: string,
): Promise<Read> {
  const read = peer.pageRecordedMessages?.bind(peer);
  if (read === undefined) return { ok: false, reason: "this runtime cannot read stored sessions" };
  try {
    const messages = new Map<string, { role: "user" | "assistant"; text: string }>();
    let selection: { submissionId: string; cursor?: string } | undefined =
      submissionId === undefined ? undefined : { submissionId };
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      const page = await read(identity, selection);
      if (page.status === "unavailable" || page.submissionId === null) {
        if (pages === 0) return { ok: false, reason: NONE };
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
    if (messages.size === 0) return { ok: false, reason: NONE };
    return {
      ok: true,
      messages: [...messages].map(([sequence, message]) => ({ sequence, ...message })),
    };
  } catch (error) {
    return failure(error);
  }
}

/** The session's admissions' ids, newest first, page by page. */
async function* submissionsNewestFirst(
  peer: RemoteProfilePeer,
  identity: EventHistoryIdentity,
): AsyncGenerator<string> {
  const page = peer.pageRecordedAdmissions?.bind(peer);
  if (page === undefined) return;
  let cursor: string | undefined;
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const read = await page(identity, cursor);
    for (const row of read.admissions) yield row.submissionId;
    if (read.nextCursor === null) return;
    cursor = read.nextCursor;
  }
}

/**
 * The session's last `count` messages, oldest first, across as many admissions (turns) as that
 * takes: it reads newest turns first and stops once it holds enough.
 */
async function recentStored(
  peer: RemoteProfilePeer,
  identity: EventHistoryIdentity,
  count: number,
): Promise<readonly StoredMessage[]> {
  const turns: (readonly StoredMessage[])[] = [];
  let total = 0;
  for await (const submissionId of submissionsNewestFirst(peer, identity)) {
    const read = await readStored(peer, identity, submissionId);
    if (read.ok) {
      turns.unshift(read.messages);
      total += read.messages.length;
    }
    if (total >= count) break;
  }
  return turns.flat().slice(-count);
}

/** Messages a resumed session shows at once; the rest of a longer conversation stays on disk. */
const RESUME_MESSAGES = 200;

/** The events that make `messages` the transcript of the stored view `viewId`. */
export function recordedEvents(
  viewId: string,
  title: string,
  messages: readonly StoredMessage[],
): UiEvent[] {
  let seq = 0;
  const events: UiEvent[] = [{ type: "session.opened", sessionId: viewId, seq: ++seq, title }];
  for (const message of messages) {
    const messageId = `${viewId}:${message.sequence}`;
    events.push(
      {
        type: "message.started",
        sessionId: viewId,
        seq: ++seq,
        messageId,
        role: message.role,
      },
      {
        type: "block.delta",
        sessionId: viewId,
        seq: ++seq,
        messageId,
        blockId: `${messageId}:text`,
        kind: "text",
        text: message.text,
      },
    );
  }
  return events;
}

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
  if (peer.pageRecordedMessages === undefined || peer.pageRecordedAdmissions === undefined) {
    return { ok: false, reason: "this runtime cannot read stored sessions" };
  }
  let messages: readonly StoredMessage[];
  try {
    messages = await recentStored(peer, { ...current, sessionId: session.id }, RESUME_MESSAGES);
  } catch (error) {
    return failure(error);
  }
  if (messages.length === 0) return { ok: false, reason: NONE };
  // Sequences may repeat from one turn to the next; the view numbers the messages itself.
  const numbered = messages.map((message, at) => ({ ...message, sequence: String(at + 1) }));
  client.push(...recordedEvents(session.id, session.title ?? "", numbered));
  client.flush();
  return { ok: true };
}

const show = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));

/**
 * Saved admissions, saved-message search and session filters over the peer; `undefined` when the
 * peer cannot read recorded sessions. Everything here only reads: nothing is replayed.
 */
export function recordedControl(
  peer: RemoteProfilePeer,
  identity: () => EventHistoryIdentity | undefined,
): RecordedControl | undefined {
  const pageRecordedAdmissions = peer.pageRecordedAdmissions?.bind(peer);
  const getAdmissionMetadata = peer.getAdmissionMetadata?.bind(peer);
  const searchRecordedMessages = peer.searchRecordedMessages?.bind(peer);
  const pageFilteredRecordedSessions = peer.pageFilteredRecordedSessions?.bind(peer);
  const pageRecordedMessages = peer.pageRecordedMessages?.bind(peer);
  const pageRecordedTurns = peer.pageRecordedTurns?.bind(peer);
  if (
    pageRecordedAdmissions === undefined ||
    getAdmissionMetadata === undefined ||
    searchRecordedMessages === undefined ||
    pageFilteredRecordedSessions === undefined ||
    pageRecordedMessages === undefined
  ) {
    return undefined;
  }
  const scope = (sessionId: string): EventHistoryIdentity => {
    const now = identity();
    if (now === undefined) throw new Error("no session is open");
    return { ...now, sessionId };
  };
  return {
    async admissions(sessionId, cursor) {
      const page = await pageRecordedAdmissions(scope(sessionId), cursor);
      return {
        items: page.admissions.map((row) => ({
          submissionId: row.submissionId,
          profileId: row.profileId,
          sequence: row.admissionSequence,
          completed: row.completion === "completed",
        })),
        next: page.nextCursor ?? undefined,
      };
    },
    async preview(submissionId) {
      const value = await getAdmissionMetadata(submissionId);
      if (value["status"] === "unavailable") return undefined;
      return Object.entries(value)
        .filter(([key]) => key !== "status")
        .map(([key, item]) => `${key}: ${show(item)}`);
    },
    async search(query, cursor) {
      const page = await searchRecordedMessages(query, cursor);
      return {
        items: page.hits.map((hit) => ({
          sessionId: hit.identity.sessionId,
          submissionId: hit.submissionId,
          sequence: hit.messageSequence,
          kind: hit.kind === "user-message" ? ("user" as const) : ("assistant" as const),
          excerpt: hit.excerpt,
        })),
        next: page.nextCursor ?? undefined,
      };
    },
    async matching({ profileId, state }) {
      const ids = new Set<string>();
      let cursor: string | undefined;
      for (let pages = 0; pages < MAX_PAGES; pages++) {
        const page = await pageFilteredRecordedSessions({ profileId, recovery: state }, cursor);
        for (const row of page.sessions) ids.add(row.identity.sessionId);
        if (page.nextCursor === null) break;
        cursor = page.nextCursor;
      }
      return ids;
    },
    async opening(sessionId) {
      try {
        // An admission holds one turn: the oldest one starts the session.
        let oldest: string | undefined;
        for await (const submissionId of submissionsNewestFirst(peer, scope(sessionId)))
          oldest = submissionId;
        if (oldest === undefined) return undefined;
        // One page is enough: the opening message leads it.
        const page = await pageRecordedMessages(scope(sessionId), { submissionId: oldest });
        if (page.status === "unavailable") return undefined;
        const first = page.messages.find((part) => part.kind === "user-message");
        if (first === undefined) return undefined;
        return page.messages
          .filter((part) => part.kind === "user-message" && part.sequence === first.sequence)
          .map((part) => part.text)
          .join("");
      } catch {
        return undefined;
      }
    },
    // Only a runtime that can page saved turns offers them.
    ...(pageRecordedTurns === undefined
      ? {}
      : {
          async turns(sessionId: string) {
            const page = await pageRecordedTurns(scope(sessionId));
            return page.turns.map(({ submissionId, prompt, answered, tools }) => ({
              submissionId,
              prompt,
              answered,
              tools,
            }));
          },
        }),
    recent: (sessionId, count) => recentStored(peer, scope(sessionId), count),
    async messages(sessionId, submissionId) {
      const now = identity();
      if (now === undefined) return { ok: false, reason: "no session is open" };
      return readStored(peer, { ...now, sessionId }, submissionId);
    },
  };
}

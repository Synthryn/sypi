import type { ClientState, ClientStore } from "../state/client-store.ts";
import { createStore, type Store } from "../state/create-store.ts";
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

/** One row block of scrollback: a message, or the line naming the session the following ones are of. */
export type Entry =
  | { readonly kind: "message"; readonly id: string; readonly previous: string | undefined }
  | { readonly kind: "session"; readonly title: string };

/** Everything this run wrote to the terminal's scrollback, in order; it only grows. */
export interface Written {
  readonly entries: readonly Entry[];
  readonly seen: ReadonlySet<string>;
  /** The session of the last message written. */
  readonly session: string | undefined;
}

const ledgers = new WeakMap<ClientStore, Store<Written>>();

/** The ledger of this terminal; it outlives a remount of the app. */
export function writtenStore(client: ClientStore): Store<Written> {
  let ledger = ledgers.get(client);
  if (ledger === undefined) {
    ledger = createStore<Written>({ entries: [], seen: new Set(), session: undefined });
    ledgers.set(client, ledger);
  }
  return ledger;
}

/** `written` with the session's newly finished messages added; the same object when there are none. */
export function withFinished(written: Written, s: ClientState, sessionId: string): Written {
  const session = s.entities.sessions[sessionId];
  if (session === undefined) return written;
  const fresh = session.messageIds
    .slice(0, finishedCount(s, sessionId))
    .filter((id) => !written.seen.has(id));
  if (fresh.length === 0) return written;
  const entries = [...written.entries];
  if (written.session !== undefined && written.session !== sessionId)
    entries.push({ kind: "session", title: session.title.trim() || "New session" });
  const seen = new Set(written.seen);
  for (const id of fresh) {
    const last = entries.at(-1);
    entries.push({ kind: "message", id, previous: last?.kind === "message" ? last.id : undefined });
    seen.add(id);
  }
  return { entries, seen, session: sessionId };
}

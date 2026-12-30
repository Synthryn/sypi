import type { ClientState, ClientStore } from "../state/client-store.ts";
import { createStore, type Store } from "../state/create-store.ts";
import { selectWaiting } from "../state/selectors.ts";

/** Whether the run's saved rows are still on their way; a lost connection brings none. */
const awaited = (s: ClientState, runId: string): boolean =>
  s.lost !== true && s.unread?.has(runId) === true;

/** Where the rows still to come of an ended run go: after its request, among what it has shown. */
function openFrom(s: ClientState, ids: readonly string[], runIds: readonly string[]): number {
  const run = runIds.find((id) => awaited(s, id));
  if (run === undefined) return ids.length;
  const request = ids.indexOf(`user-${run}`);
  const first = request < 0 ? ids.findIndex((id) => id.includes(run)) : request + 1;
  return first < 0 ? ids.length : first;
}

/**
 * How many of the session's messages, from the start, can no longer change: those go to the
 * terminal's scrollback, in order. It stops at the first one that may still change, or that a
 * message may still come before.
 */
export function finishedCount(s: ClientState, sessionId: string): number {
  const session = s.entities.sessions[sessionId];
  if (session === undefined) return 0;
  const ids = session.messageIds.slice(0, openFrom(s, session.messageIds, session.runIds));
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

/** What a terminal with shell integration marks (OSC 133) makes of an entry, as SyTUI names it. */
export type Mark = "prompt" | "output" | { readonly end: number };

/**
 * One row block of scrollback: a message, the line naming the session the following ones are of, or
 * the empty row that closes a finished turn.
 */
export type Entry =
  | {
      readonly kind: "message";
      readonly id: string;
      readonly previous: string | undefined;
      readonly mark: Mark | undefined;
    }
  | { readonly kind: "session"; readonly title: string }
  | { readonly kind: "end"; readonly mark: Mark };

/** Everything this run wrote to the terminal's scrollback, in order; it only grows. */
export interface Written {
  readonly entries: readonly Entry[];
  /** The messages that are done with: written, or too old to be written any more. */
  readonly seen: ReadonlySet<string>;
  /** The runs whose end has been written. */
  readonly ended: ReadonlySet<string>;
  /** The session of the last message written. */
  readonly session: string | undefined;
}

const ledgers = new WeakMap<ClientStore, Store<Written>>();

/** The ledger of this terminal; it outlives a remount of the app. */
export function writtenStore(client: ClientStore): Store<Written> {
  let ledger = ledgers.get(client);
  if (ledger === undefined) {
    ledger = createStore<Written>({
      entries: [],
      seen: new Set(),
      ended: new Set(),
      session: undefined,
    });
    ledgers.set(client, ledger);
  }
  return ledger;
}

/**
 * `written` with the session's newly finished messages added, and the end of its last run once
 * that is over and all of it is written; the same object when there is nothing to add. A message that
 * arrives ahead of one already written (an older page of a resumed session) is passed over: rows
 * cannot be put above those the terminal holds, and below them it would read as new. The first
 * message that is not `ready` to be drawn, and all after it, wait.
 */
export function withFinished(
  written: Written,
  s: ClientState,
  sessionId: string,
  ready: (id: string) => boolean = () => true,
): Written {
  const session = s.entities.sessions[sessionId];
  if (session === undefined) return written;
  const finished = finishedCount(s, sessionId);
  const next = session.messageIds.findLastIndex((id) => written.seen.has(id)) + 1;
  const passed = session.messageIds.slice(0, next).filter((id) => !written.seen.has(id));
  const waits = session.messageIds.findIndex((id, at) => at >= next && at < finished && !ready(id));
  const count = waits < 0 ? finished : waits;
  const fresh = session.messageIds.slice(next, count);
  const runId = session.runIds.at(-1) ?? "";
  const status = s.entities.runs[runId]?.status;
  const over =
    status !== undefined &&
    status !== "running" &&
    !awaited(s, runId) &&
    count === session.messageIds.length &&
    !written.ended.has(runId) &&
    (fresh.length > 0 || (written.session === sessionId && written.entries.at(-1)?.kind !== "end"));
  if (fresh.length === 0 && !over)
    return passed.length === 0
      ? written
      : { ...written, seen: new Set([...written.seen, ...passed]) };
  const entries = [...written.entries];
  if (written.session !== undefined && written.session !== sessionId)
    entries.push({ kind: "session", title: session.title.trim() || "New session" });
  const seen = new Set([...written.seen, ...passed]);
  for (const id of fresh) {
    const last = entries.at(-1);
    const previous = last?.kind === "message" ? last.id : undefined;
    const role = s.entities.messages[id]?.role;
    const mark =
      role === "user"
        ? "prompt"
        : role === "assistant" && s.entities.messages[previous ?? ""]?.role !== "assistant"
          ? "output"
          : undefined;
    entries.push({ kind: "message", id, previous, mark });
    seen.add(id);
  }
  let ended = written.ended;
  if (over) {
    entries.push({ kind: "end", mark: { end: status === "done" ? 0 : 1 } });
    ended = new Set(ended).add(runId);
  }
  return { entries, seen, ended, session: sessionId };
}

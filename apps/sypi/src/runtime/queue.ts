import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import { createStore, type Store } from "../state/create-store.ts";
import { failure, type ControlResult } from "./control.ts";

type RuntimeQueue = NonNullable<RuntimeClientSnapshot["queue"]>;
type RuntimeRow = RuntimeQueue["rows"][number];

type QueueRowState = "queued" | "running" | "suspended";

/** One message waiting behind (or being served by) the provider. */
export interface QueueRow {
  /** Stable for the life of the row; what `remove` and `resume` take. */
  readonly id: string;
  /** The session the message was sent in. */
  readonly sessionId: string;
  readonly state: QueueRowState;
  readonly profile: string;
  readonly text: string;
  /** This window sent it, and the runtime will not start it until the person continues the queue. */
  readonly held?: true;
}

export interface QueueView {
  readonly rows: readonly QueueRow[];
  /** Sessions whose queued rows the runtime holds until the person continues (after a stop, or a failed turn). */
  readonly pausedSessions: readonly string[];
  /** A message here waits for a run that is not among the rows. */
  readonly busyElsewhere?: true;
}

/** A run this window sent that ended; its session may not be the one shown. */
interface EndedRun {
  /** The submission it ran, which the session's projection names the run by. */
  readonly runId: string;
  readonly sessionId: string;
  /** Stopped by anything but this window: another window, a removal, the runtime shutting down. */
  readonly state: "completed" | "failed" | "stopped";
  /** How long it ran, from when this window first saw it running. */
  readonly ranMs: number;
}

/** What the queue tells about sessions beyond the one shown. */
export interface QueueOutside {
  /** The runs of this window's that the latest queue read saw end. */
  readonly ended: readonly EndedRun[];
  /** The session each waiting approval belongs to, by approval id. */
  readonly approvalSessions: Readonly<Record<string, string>>;
}

/** The window the queue belongs to: rows it sent carry its `clientId`. */
export interface QueueWindow {
  readonly clientId: string;
  readonly now?: () => number;
}

/** The runtime calls the queue needs; the fixture has none. */
export interface QueuePort {
  mutate(action: "remove" | "resume", row: RuntimeRow): Promise<RuntimeQueue>;
  /** Releases one session's held messages, or every session's without an identity. */
  continue(identity?: EventHistoryIdentity): Promise<RuntimeQueue>;
  /** Stops the active run and lets the queue go on with the next message. */
  stopAndContinue(): Promise<void>;
}

/** The queued messages and what a person can do with them. */
export interface QueueSource {
  readonly view: Store<QueueView>;
  readonly outside: Store<QueueOutside>;
  /** Replaces the view with a readback or notification; an older one than already seen is ignored. */
  follow(queue: RuntimeQueue | undefined): void;
  /** Same for a notification's raw params; a malformed one is dropped and the next readback restores the list. */
  followNotice(params: unknown): void;
  /** Withdraw this message (queued or suspended) and no other. */
  remove(id: string): Promise<ControlResult>;
  /** Re-admit a suspended message under its original profile. */
  resume(id: string): Promise<ControlResult>;
  /** Let a paused session's queue go on (every paused session's without one). */
  continue(sessionId?: string): Promise<ControlResult>;
  stopAndContinue(): Promise<ControlResult>;
}

/** The queue as its owner holds it. */
export interface OwnedQueue extends QueueSource {
  /** This window stopped that run: its end is the person's own doing and is not reported. */
  stopping(sessionId: string, submissionId: string): void;
}

const EMPTY: QueueView = { rows: [], pausedSessions: [] };
const NOTHING_OUTSIDE: QueueOutside = { ended: [], approvalSessions: {} };
const ENDED: Readonly<Record<string, EndedRun["state"]>> = {
  completed: "completed",
  failed: "failed",
  cancelled: "stopped",
};
const NOT_CONNECTED: ControlResult = { ok: false, reason: "no runtime is connected" };
const LIVE: readonly string[] = ["queued", "running", "suspended"];

const rowId = (row: RuntimeRow): string => JSON.stringify(row.scope);

/** Without a `port` (the fixture) the queue is only ever what `follow` is given. */
export function createQueueSource(
  port?: QueuePort,
  /** Sees every queue that was not stale, e.g. to hand its children on. */
  observe?: (queue: RuntimeQueue) => void,
  /** Reads a queue notice's parameters; without it (the fixture) notices are dropped. */
  parseNotice?: (params: unknown) => RuntimeQueue,
  self?: QueueWindow,
): OwnedQueue {
  const view = createStore<QueueView>(EMPTY);
  const outside = createStore<QueueOutside>(NOTHING_OUTSIDE);
  const now = self?.now ?? Date.now;
  // This window's rows seen queued or running, with when each was first seen running.
  const sent = new Map<string, number | undefined>();
  const stopped = new Set<string>();
  let known = new Map<string, RuntimeRow>();
  let paused = new Map<string, EventHistoryIdentity>();
  let seen: { readonly epoch: string; readonly cursor: bigint } | undefined;

  const endedRuns = (queue: RuntimeQueue): EndedRun[] => {
    const ended: EndedRun[] = [];
    for (const row of queue.rows) {
      if (row.scope.clientId !== self?.clientId) continue;
      const id = rowId(row);
      const since = sent.get(id);
      if (LIVE.includes(row.state)) {
        if (since === undefined) sent.set(id, row.state === "running" ? now() : undefined);
        continue;
      }
      if (!sent.has(id)) continue;
      sent.delete(id);
      const state = ENDED[row.state];
      const stop = `${row.scope.identity.sessionId}\n${row.scope.submissionId}`;
      if (state === undefined || (state === "stopped" && stopped.delete(stop))) continue;
      const sessionId = row.scope.identity.sessionId;
      const runId = row.scope.submissionId;
      ended.push({ runId, sessionId, state, ranMs: since === undefined ? 0 : now() - since });
    }
    return ended;
  };

  const source: OwnedQueue = {
    view,
    outside,
    stopping(sessionId, submissionId) {
      stopped.add(`${sessionId}\n${submissionId}`);
    },
    follow(queue) {
      if (queue === undefined) return;
      const cursor = BigInt(queue.cursor);
      if (seen?.epoch === queue.epoch && cursor < seen.cursor) return;
      seen = { epoch: queue.epoch, cursor };
      observe?.(queue);
      const live = queue.rows.filter((row) => LIVE.includes(row.state));
      known = new Map(live.map((row) => [rowId(row), row]));
      paused = new Map(queue.pausedSessions.map((identity) => [identity.sessionId, identity]));
      outside.set({
        ended: endedRuns(queue),
        approvalSessions: Object.fromEntries(
          queue.waitingApprovals.flatMap((waiting) =>
            waiting.identity === undefined
              ? []
              : [[waiting.approvalId, waiting.identity.sessionId]],
          ),
        ),
      });
      view.set({
        pausedSessions: [...paused.keys()],
        ...(queue.busyElsewhere === true ? { busyElsewhere: true } : {}),
        rows: live.map((row) => ({
          id: rowId(row),
          sessionId: row.scope.identity.sessionId,
          state: row.state as QueueRowState,
          profile: row.profileId,
          text: row.text,
          ...(row.held === true && row.scope.clientId === self?.clientId ? { held: true } : {}),
        })),
      });
    },
    followNotice(params) {
      try {
        if (parseNotice !== undefined) source.follow(parseNotice(params));
      } catch {
        // A malformed notice is dropped.
      }
    },
    async remove(id) {
      return act("remove", id);
    },
    async resume(id) {
      return act("resume", id);
    },
    async continue(sessionId) {
      if (port === undefined) return NOT_CONNECTED;
      const identity = sessionId === undefined ? undefined : paused.get(sessionId);
      if (sessionId !== undefined && identity === undefined) {
        return { ok: false, reason: "that session's queue is not paused" };
      }
      try {
        source.follow(await port.continue(identity));
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    async stopAndContinue() {
      if (port === undefined) return NOT_CONNECTED;
      try {
        await port.stopAndContinue();
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
  };

  async function act(action: "remove" | "resume", id: string): Promise<ControlResult> {
    if (port === undefined) return NOT_CONNECTED;
    const row = known.get(id);
    if (row === undefined) {
      return { ok: false, reason: "that message is no longer queued" };
    }
    try {
      source.follow(await port.mutate(action, row));
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  }
  return source;
}

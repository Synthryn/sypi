import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import { createStore, type Store } from "../state/create-store.ts";
import { failure, type ControlResult } from "./control.ts";

type RuntimeQueue = NonNullable<RuntimeClientSnapshot["queue"]>;
type RuntimeRow = RuntimeQueue["rows"][number];

export type QueueRowState = "queued" | "running" | "suspended";

/** One message waiting behind (or being served by) the provider. */
export interface QueueRow {
  /** Stable for the life of the row; what `remove` and `resume` take. */
  readonly id: string;
  /** The session the message was sent in. */
  readonly sessionId: string;
  readonly state: QueueRowState;
  readonly profile: string;
  readonly text: string;
}

export interface QueueView {
  readonly rows: readonly QueueRow[];
  /** Sessions whose queued rows the runtime holds until the person continues (after a stop, or a failed turn). */
  readonly pausedSessions: readonly string[];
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

const EMPTY: QueueView = { rows: [], pausedSessions: [] };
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
): QueueSource {
  const view = createStore<QueueView>(EMPTY);
  let known = new Map<string, RuntimeRow>();
  let paused = new Map<string, EventHistoryIdentity>();
  let seen: { readonly epoch: string; readonly cursor: bigint } | undefined;

  const source: QueueSource = {
    view,
    follow(queue) {
      if (queue === undefined) return;
      const cursor = BigInt(queue.cursor);
      if (seen?.epoch === queue.epoch && cursor < seen.cursor) return;
      seen = { epoch: queue.epoch, cursor };
      observe?.(queue);
      const live = queue.rows.filter((row) => LIVE.includes(row.state));
      known = new Map(live.map((row) => [rowId(row), row]));
      paused = new Map(queue.pausedSessions.map((identity) => [identity.sessionId, identity]));
      view.set({
        pausedSessions: [...paused.keys()],
        rows: live.map((row) => ({
          id: rowId(row),
          sessionId: row.scope.identity.sessionId,
          state: row.state as QueueRowState,
          profile: row.profileId,
          text: row.text,
        })),
      });
    },
    followNotice(params) {
      try {
        if (parseNotice !== undefined) source.follow(parseNotice(params));
      } catch {
        // See the contract: dropped.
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

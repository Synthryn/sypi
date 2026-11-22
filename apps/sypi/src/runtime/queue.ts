import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import {
  privateRuntimeQueue,
  type createRemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { createStore, type Store } from "../state/store.ts";
import type { SubagentSource } from "./subagents.ts";
import { failure, type ControlResult } from "./control.ts";

type RuntimeQueue = NonNullable<RuntimeClientSnapshot["queue"]>;
type RuntimeRow = RuntimeQueue["rows"][number];

export type QueueRowState = "queued" | "running" | "suspended";

/** One message waiting behind (or being served by) the provider. */
export interface QueueRow {
  /** Stable for the life of the row; what `remove` and `resume` take. */
  readonly id: string;
  readonly state: QueueRowState;
  readonly profile: string;
  readonly text: string;
}

export interface QueueView {
  readonly rows: readonly QueueRow[];
  /** The runtime holds queued rows until the person continues (after a stop, or a blocked turn). */
  readonly paused: boolean;
}

/** The two runtime calls the queue needs; the fixture has none. */
export interface QueuePort {
  mutate(action: "remove" | "resume" | "continue", row?: RuntimeRow): Promise<RuntimeQueue>;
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
  /** Let the paused queue go on. */
  continue(): Promise<ControlResult>;
  stopAndContinue(): Promise<ControlResult>;
}

const EMPTY: QueueView = { rows: [], paused: false };
const NOT_CONNECTED: ControlResult = { ok: false, reason: "no runtime is connected" };
const LIVE: readonly string[] = ["queued", "running", "suspended"];

const rowId = (row: RuntimeRow): string => JSON.stringify(row.scope);

/** Without a `port` (the fixture) the queue is only ever what `follow` is given. */
export function createQueueSource(
  port?: QueuePort,
  /** Sees every queue that was not stale, e.g. to hand its children on. */
  observe?: (queue: RuntimeQueue) => void,
): QueueSource {
  const view = createStore<QueueView>(EMPTY);
  let known = new Map<string, RuntimeRow>();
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
      view.set({
        paused: queue.paused,
        rows: live.map((row) => ({
          id: rowId(row),
          state: row.state as QueueRowState,
          profile: row.profileId,
          text: row.text,
        })),
      });
    },
    followNotice(params) {
      try {
        source.follow(privateRuntimeQueue(params));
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
    async continue() {
      return act("continue");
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

  async function act(
    action: "remove" | "resume" | "continue",
    id?: string,
  ): Promise<ControlResult> {
    if (port === undefined) return NOT_CONNECTED;
    const row = id === undefined ? undefined : known.get(id);
    if (id !== undefined && row === undefined) {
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

/** The queue over a connected peer; `target` is the run to stop, if one is active. */
export function peerQueue(
  peer: ReturnType<typeof createRemoteProfilePeer>,
  subagents: SubagentSource,
  target: () =>
    | { identity: EventHistoryIdentity; submissionId: string; execution: ExecutionIdentity }
    | undefined,
): QueueSource {
  const port: QueuePort = {
    mutate: (action, row) =>
      peer.mutateQueue?.(action, row) ?? Promise.reject(new Error("this runtime has no queue")),
    async stopAndContinue() {
      const active = target() ?? (await peer.openWorkspace()).activeStop;
      if (active === undefined) throw new Error("nothing is running");
      await peer.stopAndContinue?.(active.identity, active.submissionId, active.execution);
    },
  };
  return createQueueSource(port, (queue) => subagents.follow(queue.children ?? [], Date.now()));
}

import type { RuntimeClientSnapshot } from "../../../apps/tui/src/shell/shell.tsx";
import {
  replayEventProjection,
  type EventHistoryIdentity,
  type ReplayResult,
} from "../../protocol/src/event-contract.ts";

export type ClientSessionResult =
  | { readonly status: "applied"; readonly duplicates: number }
  | { readonly status: "resync-required"; readonly reason: string };

type RuntimeData = Pick<
  RuntimeClientSnapshot,
  "profile" | "transcript" | "selectionRevision" | "queue"
>;
type ResyncRequest = (reason: string) => void;
type SnapshotSink = (snapshot: RuntimeClientSnapshot) => void;

function sameIdentity(left: EventHistoryIdentity, right: EventHistoryIdentity): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

function failure(
  result: Exclude<ReplayResult, { status: "applied" }>,
): Extract<ClientSessionResult, { status: "resync-required" }> {
  return { status: "resync-required", reason: result.reason };
}

/** Projects runtime history into the UI; it has no command submission or authority surface. */
export function createClientSession(sink: SnapshotSink, requestResync: ResyncRequest) {
  let connection: RuntimeClientSnapshot["connection"] = "disconnected";
  let snapshot: RuntimeClientSnapshot | undefined;
  let snapshotFrame: Uint8Array | undefined;
  let eventFrames: Uint8Array[] = [];

  const publish = (projection: RuntimeClientSnapshot["projection"], data: RuntimeData) => {
    snapshot = {
      connection,
      profile: { ...data.profile },
      projection,
      transcript: [...data.transcript],
      ...(data.queue === undefined ? {} : { queue: data.queue }),
      ...(data.selectionRevision === undefined
        ? {}
        : { selectionRevision: data.selectionRevision }),
    };
    sink(snapshot);
  };

  const resync = (reason: string): ClientSessionResult => {
    requestResync(reason);
    return { status: "resync-required", reason };
  };

  const handleFailure = (
    result: Exclude<ReplayResult, { status: "applied" }>,
  ): ClientSessionResult => {
    const update = failure(result);
    requestResync(update.reason);
    return update;
  };

  return {
    get snapshot(): RuntimeClientSnapshot | undefined {
      return snapshot;
    },

    setConnection(next: RuntimeClientSnapshot["connection"]): void {
      if (connection === next) return;
      connection = next;
      if (snapshot) {
        snapshot = { ...snapshot, connection };
        sink(snapshot);
      }
    },

    replaceSnapshot(frame: Uint8Array, runtime: RuntimeClientSnapshot): ClientSessionResult {
      const result = replayEventProjection(frame, []);
      if (result.status !== "applied") return handleFailure(result);
      if (!sameIdentity(result.projection.identity, runtime.projection.identity)) {
        return resync("snapshot-identity-mismatch");
      }

      snapshotFrame = frame.slice();
      eventFrames = [];
      publish(result.projection, runtime);
      return { status: "applied", duplicates: result.duplicates };
    },

    receiveEventFrames(frames: readonly Uint8Array[]): ClientSessionResult {
      if (!snapshot || !snapshotFrame) return resync("snapshot-required");
      if (frames.length > 128) return resync("limit-exceeded");

      const candidateFrames = [...eventFrames, ...frames];
      const result = replayEventProjection(snapshotFrame, candidateFrames);
      if (result.status !== "applied") return handleFailure(result);

      if (result.projection.cursor !== snapshot.projection.cursor) {
        eventFrames = candidateFrames.map((frame) => frame.slice());
        publish(result.projection, snapshot);
      }
      return { status: "applied", duplicates: result.duplicates };
    },

    updateRuntimeSnapshot(runtime: RuntimeClientSnapshot): ClientSessionResult {
      if (!snapshot) return resync("snapshot-required");
      if (!sameIdentity(snapshot.projection.identity, runtime.projection.identity)) {
        return resync("snapshot-identity-mismatch");
      }

      publish(snapshot.projection, runtime);
      return { status: "applied", duplicates: 0 };
    },
  };
}

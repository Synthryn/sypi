import type { RuntimeClientSnapshot } from "./snapshot.ts";
import { decodeEventEnvelope, isActivity, sameIdentity } from "../../protocol/src/event-decode.ts";
import { replayEventProjection } from "../../protocol/src/event-projection.ts";
import { applyActivity, EMPTY_RUN_ACTIVITY, type RunActivityView } from "./run-activity.ts";

type ClientSessionResult =
  | { readonly status: "applied"; readonly duplicates: number }
  | { readonly status: "resync-required"; readonly reason: string };

type RuntimeData = Pick<
  RuntimeClientSnapshot,
  "profile" | "session" | "transcript" | "selectionRevision" | "queue" | "todos" | "asks" | "jobs"
>;
/** The submissions of `projection` that have ended. */
const endedRuns = ({ submissions }: RuntimeClientSnapshot["projection"]): string[] =>
  submissions.filter((run) => run.terminal !== null).map((run) => run.submissionId);

type ResyncRequest = (reason: string) => void;
type SnapshotSink = (snapshot: RuntimeClientSnapshot) => void;
type ActivitySink = (activity: RunActivityView) => void;

/** Projects runtime history into the UI; it has no command submission or authority surface. */
export function createClientSession(
  sink: SnapshotSink,
  requestResync: ResyncRequest,
  onActivity?: ActivitySink,
) {
  let connection: RuntimeClientSnapshot["connection"] = "disconnected";
  let snapshot: RuntimeClientSnapshot | undefined;
  let snapshotFrame: Uint8Array | undefined;
  let eventFrames: Uint8Array[] = [];
  /** The runs that had ended when the transcript was read. */
  let settled = new Set<string>();
  let activity: RunActivityView = EMPTY_RUN_ACTIVITY;
  let activityCursor = -1n;
  // Question events folded from frames, so a snapshot read before them cannot erase what they showed.
  const askEvents = new Map<string, { cursor: bigint; open: boolean }>();
  // Cursor of the newest todo.updated folded, for the same reason.
  let todoCursor = -1n;

  // Activity never changes the lifecycle projection, so it is folded here, once per cursor.
  const foldActivity = (frames: readonly Uint8Array[]) => {
    const before = activity;
    for (const frame of frames) {
      const envelope = decodeEventEnvelope(frame);
      if (!envelope || BigInt(envelope.cursor) <= activityCursor) continue;
      activityCursor = BigInt(envelope.cursor);
      if (isActivity(envelope.event)) activity = applyActivity(activity, envelope.event);
      const { event } = envelope;
      if (event.kind === "todo.updated") todoCursor = activityCursor;
      if (event.kind === "ask.requested" || event.kind === "ask.resolved")
        askEvents.set(event.askId, {
          cursor: activityCursor,
          open: event.kind === "ask.requested",
        });
    }
    if (activity !== before) onActivity?.(activity);
  };

  const publish = (projection: RuntimeClientSnapshot["projection"], data: RuntimeData) => {
    const unread = endedRuns(projection).filter((id) => !settled.has(id));
    snapshot = {
      connection,
      profile: { ...data.profile },
      session: { ...data.session },
      projection,
      transcript: [...data.transcript],
      ...(unread.length === 0 ? {} : { unread }),
      ...(data.queue === undefined ? {} : { queue: data.queue }),
      ...(data.todos === undefined ? {} : { todos: data.todos }),
      ...(data.asks === undefined ? {} : { asks: data.asks }),
      ...(data.jobs === undefined ? {} : { jobs: data.jobs }),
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

  return {
    get snapshot(): RuntimeClientSnapshot | undefined {
      return snapshot;
    },

    /** Todos, current intent and tool timing, folded from activity events. */
    get activity(): RunActivityView {
      return activity;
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
      if (result.status !== "applied") return resync(result.reason);
      if (!sameIdentity(result.projection.identity, runtime.projection.identity)) {
        return resync("snapshot-identity-mismatch");
      }

      // Another session's journal has its own cursors: nothing folded so far applies to it.
      const switched =
        snapshot !== undefined &&
        !sameIdentity(snapshot.projection.identity, result.projection.identity);
      if (switched) {
        askEvents.clear();
        todoCursor = -1n;
        activity = EMPTY_RUN_ACTIVITY;
      }
      // Events that arrived while this read was in flight are newer than a read that began before them.
      const newer = switched
        ? []
        : eventFrames.filter((held) => {
            const envelope = decodeEventEnvelope(held);
            return (
              envelope !== undefined && BigInt(envelope.cursor) > BigInt(result.projection.cursor)
            );
          });
      const replayed = newer.length === 0 ? result : replayEventProjection(frame, newer);
      const kept = replayed.status === "applied" ? newer : [];
      const projection = replayed.status === "applied" ? replayed.projection : result.projection;
      snapshotFrame = frame.slice();
      settled = new Set(endedRuns(result.projection));
      eventFrames = kept;
      // A snapshot already summarizes its history; only later frames are folded as activity.
      activityCursor = BigInt(result.projection.cursor);
      // Its todo list seeds a client that attached mid-run, unless a newer one has been folded.
      const todos = todoCursor > activityCursor ? activity.todos : (runtime.todos ?? []);
      if (todoCursor <= activityCursor) todoCursor = -1n;
      // A question or answer newer than this snapshot is not in it: the read began before it.
      const newerAsk = (askId: string) => (askEvents.get(askId)?.cursor ?? -1n) > activityCursor;
      for (const [askId, { cursor }] of askEvents)
        if (cursor <= activityCursor) askEvents.delete(askId);
      const asks = [
        ...(runtime.asks ?? []).filter(
          (ask) => !newerAsk(ask.askId) || askEvents.get(ask.askId)?.open,
        ),
        ...activity.asks.filter(
          (ask) =>
            newerAsk(ask.askId) && !(runtime.asks ?? []).some((read) => read.askId === ask.askId),
        ),
      ];
      // A job's ending is one event; a snapshot that passed it is the only place it is still told.
      const jobs = [
        ...(runtime.jobs ?? []).map(
          (read) =>
            activity.jobs.find((seen) => seen.jobId === read.jobId && seen.status !== "running") ??
            read,
        ),
        ...activity.jobs.filter(
          (seen) => !(runtime.jobs ?? []).some((j) => j.jobId === seen.jobId),
        ),
      ];
      const before = activity;
      if (jobs.some((job, i) => job !== activity.jobs[i])) activity = { ...activity, jobs };
      if (
        todos.length > 0 ||
        asks.length > 0 ||
        activity.todos.length > 0 ||
        activity.asks.length > 0
      ) {
        activity = { ...activity, todos, asks };
      }
      publish(projection, runtime);
      // After the publish: a listener reads the session the snapshot now shows, not the one left.
      if (activity !== before) onActivity?.(activity);
      return { status: "applied", duplicates: result.duplicates };
    },

    receiveEventFrames(frames: readonly Uint8Array[]): ClientSessionResult {
      if (!snapshot || !snapshotFrame) return resync("snapshot-required");
      if (frames.length > 128) return resync("limit-exceeded");

      const candidateFrames = [...eventFrames, ...frames];
      const result = replayEventProjection(snapshotFrame, candidateFrames);
      if (result.status !== "applied") return resync(result.reason);

      if (result.projection.cursor !== snapshot.projection.cursor) {
        eventFrames = candidateFrames.map((frame) => frame.slice());
        publish(result.projection, snapshot);
      }
      foldActivity(frames);
      return { status: "applied", duplicates: result.duplicates };
    },

    updateRuntimeSnapshot(runtime: RuntimeClientSnapshot): ClientSessionResult {
      if (!snapshot) return resync("snapshot-required");
      if (!sameIdentity(snapshot.projection.identity, runtime.projection.identity)) {
        return resync("snapshot-identity-mismatch");
      }

      settled = new Set(endedRuns(runtime.projection));
      publish(snapshot.projection, runtime);
      return { status: "applied", duplicates: 0 };
    },
  };
}

import type { RuntimeClientSnapshot } from "../../../../packages/client/src/snapshot.ts";
import type { QueuePort } from "../../../../apps/sypi/src/runtime/queue.ts";

export type TestQueue = NonNullable<RuntimeClientSnapshot["queue"]>;
type Row = TestQueue["rows"][number];

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "work" };

export const queuedRow = (
  index: number,
  state: Row["state"] = "queued",
  profileId = "work",
  text = `Draft ${index + 1}`,
): Row => ({
  scope: { identity, clientId: "client", submissionId: `message-${index}` },
  admissionSequence: String(index + 1),
  state,
  version: "1",
  profileId,
  text,
});

/** `pausedSessions` are session ids whose queues the runtime holds. */
export const queueOf = (
  rows: readonly Row[],
  cursor = 1,
  pausedSessions: readonly string[] = [],
): TestQueue => ({
  epoch: "epoch",
  cursor: String(cursor),
  providerCapacity: 1,
  pausedSessions: pausedSessions.map((sessionId) => ({ ...identity, sessionId })),
  mode: "fifo",
  controller: null,
  approvals: [],
  waitingApprovals: [],
  rows: [...rows],
});

/** A port over an in-memory queue that records what was asked and answers like the runtime does. */
export function fakeQueuePort(initial: TestQueue) {
  const log: string[] = [];
  let queue = initial;
  let refusal: string | undefined;
  const bump = (next: Partial<TestQueue>): TestQueue =>
    (queue = { ...queue, ...next, cursor: String(Number(queue.cursor) + 1) });
  const port: QueuePort = {
    mutate(action, row) {
      log.push(`${action} ${row.scope.submissionId}`);
      if (refusal !== undefined) return Promise.reject(new Error(refusal));
      if (action === "resume") return Promise.reject(new Error("Admitted profile was deleted"));
      return Promise.resolve(
        bump({
          rows: queue.rows.filter((entry) => entry.scope.submissionId !== row.scope.submissionId),
        }),
      );
    },
    continue(held) {
      log.push(held === undefined ? "continue" : `continue ${held.sessionId}`);
      if (refusal !== undefined) return Promise.reject(new Error(refusal));
      return Promise.resolve(
        bump({
          pausedSessions:
            held === undefined
              ? []
              : queue.pausedSessions.filter((entry) => entry.sessionId !== held.sessionId),
        }),
      );
    },
    stopAndContinue() {
      log.push("stopAndContinue");
      return refusal === undefined ? Promise.resolve() : Promise.reject(new Error(refusal));
    },
  };
  return {
    port,
    log,
    current: () => queue,
    /** The runtime changes the queue by itself (a stop pauses it, a message arrives). */
    publish: (next: Partial<TestQueue>) => bump(next),
    refuseWith: (reason: string | undefined) => (refusal = reason),
  };
}

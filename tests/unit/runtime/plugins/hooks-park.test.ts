import { expect, it, vi } from "vitest";
import type { ContributionRecord } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import {
  PluginEventPublisher,
  type ObserverConnection,
} from "../../../../packages/runtime/src/plugins/hooks.ts";

const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};
const record = {
  key: { origin: "local", packageId: "observer", contributionId: "o", generation: "generation" },
  descriptor: {
    kind: "observer",
    contributionId: "o",
    phase: "run.settled",
    handler: { id: "observe", inputContract: "observer-v1", outputContract: "observed-v1" },
  },
} as unknown as ContributionRecord;

/** One worker's connection for the same host instance; records deliveries and wake requests. */
function worker(parking: boolean) {
  const seen: unknown[] = [];
  const wake = vi.fn<() => Promise<void>>(() => new Promise<void>(() => {}));
  const connection = {
    instance: { instanceId: "observer", runtimeId: "runtime", profileId: "profile" },
    queueEvents: 8,
    parking,
    eligible: () => true,
    belongsTo: () => true,
    associated: () => true,
    observe: async (params: { event: unknown; observationId: string; instanceId: string }) => {
      seen.push(params.event);
      return {
        instanceId: params.instanceId,
        observationId: params.observationId,
        status: "observed",
      };
    },
    wake,
    cancel: () => {},
    fence: () => {},
    closed: () => {},
    reserve: () => {},
    release: () => {},
  } as unknown as ObserverConnection;
  return { connection, seen, wake };
}

it("a stopping worker renewing a kept subscription leaves it parked, so the next event wakes the host", async () => {
  const events = new PluginEventPublisher();
  const running = worker(false);
  const kept = events.subscribe(running.connection, record);
  events.parkConnection("observer");
  // The same worker asks again after the park began: the stream must not be bound to it.
  const stopping = worker(true);
  expect(events.subscribe(stopping.connection, record).subscriptionId).toBe(kept.subscriptionId);
  events.publish({
    origin: { profileId: "profile", configRevision: "config", submissionId: "turn" },
    event: {
      phase: "run.settled",
      eventId: "event",
      revision: "1",
      outcome: "completed",
      relatedId: "record",
      subject: { kind: "none" },
      context: { kind: "operation", scope },
    },
  });
  await vi.waitFor(() => expect(running.wake).toHaveBeenCalledTimes(1));
  expect(stopping.seen).toEqual([]);
  expect(running.seen).toEqual([]);
});

import { expect, it } from "vitest";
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
const handler = { id: "observe", inputContract: "observer-v1", outputContract: "observed-v1" };
const event = {
  phase: "message.committed" as const,
  eventId: "event",
  revision: "1",
  outcome: "completed" as const,
  relatedId: "record",
  subject: { kind: "none" as const },
  context: { kind: "operation" as const, scope },
  message: { role: "assistant" as const, text: "All done." },
};

/** An observer connection that records the events it is given. */
function observer(includeText: boolean | undefined, name: string) {
  const seen: unknown[] = [];
  const instance = { instanceId: name, runtimeId: "runtime", profileId: "profile" };
  const connection = {
    instance,
    queueEvents: 8,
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
    cancel: () => {},
    fence: () => {},
    closed: () => {},
    reserve: () => {},
    release: () => {},
  } as unknown as ObserverConnection;
  const record = {
    key: { origin: "local", packageId: name, contributionId: "o", generation: "generation" },
    descriptor: {
      kind: "observer",
      contributionId: "o",
      phase: "message.committed",
      handler,
      ...(includeText ? { includeText: true } : {}),
    },
  } as unknown as ContributionRecord;
  return { connection, record, seen };
}

it("committed text reaches only the observer that asked for it", async () => {
  const events = new PluginEventPublisher();
  const plain = observer(false, "plain");
  const wanting = observer(true, "wanting");
  expect(events.wantsCommittedText()).toBe(false);
  events.subscribe(plain.connection, plain.record);
  expect(events.wantsCommittedText()).toBe(false);
  events.subscribe(wanting.connection, wanting.record);
  expect(events.wantsCommittedText()).toBe(true);
  events.publish({
    origin: { profileId: "profile", configRevision: "config", submissionId: "turn" },
    event,
  });
  await events.settleConnection("plain");
  await events.settleConnection("wanting");
  expect(wanting.seen).toEqual([event]);
  const { message: _withheld, ...bare } = event;
  expect(plain.seen).toEqual([bare]);
});

it("settling a retiring connection ends when its queued event is dropped behind a slow observer", async () => {
  const events = new PluginEventPublisher();
  const slow = observer(false, "slow");
  const retiring = observer(false, "retiring");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const observe = slow.connection.observe.bind(slow.connection);
  slow.connection.observe = async (...args) => {
    await gate;
    return observe(...args);
  };
  // Subscribed first, so it is delivered to first and holds the single delivery loop.
  events.subscribe(slow.connection, slow.record);
  events.subscribe(retiring.connection, retiring.record);
  events.publish({
    origin: { profileId: "profile", configRevision: "config", submissionId: "turn" },
    event,
  });
  // The host is being retired by the time its turn comes: delivery closes the subscription.
  retiring.connection.eligible = () => false;
  const settled = events.settleConnection("retiring");
  release();
  await settled;
  expect(retiring.seen).toEqual([]);
});

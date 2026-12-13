import { expect, it } from "vitest";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { ContributionRecord } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import {
  encodePublicResult,
  parsePublicNotification,
  parsePublicRequest,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import type {
  PluginPresentationBackend,
  PresentationDelivery,
} from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { AttachmentContributions } from "../../../../packages/runtime/src/service/plugin-contributions.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const context = {
  protocol: { major: 1, minor: 1 },
  features: ["plugin.commands.v1", "plugin.contributions.v1"],
  contributionMode: portableContributionMode,
} as const;

/** A tool record the size a real plugin's is: over 1 KB. */
const record = (packageId: string, index: number): ContributionRecord => ({
  key: {
    origin: `local:${packageId}`,
    packageId,
    contributionId: `${packageId}.tool${index}`,
    generation: "generation",
  },
  package: {
    origin: `local:${packageId}`,
    id: packageId,
    digest: `sha256:${"a".repeat(64)}`,
    version: { major: 0, minor: 1, patch: 0 },
  },
  registrationId: `registration:${packageId}:${index}`,
  revision: `record:${packageId}:${index}`,
  state: "eligible",
  descriptor: {
    kind: "tool",
    contributionId: `${packageId}.tool${index}`,
    description: "d".repeat(1000),
    handler: {
      id: `${packageId}.tool${index}`,
      inputContract: "json-v1",
      outputContract: "json-v1",
    },
    inputSchemaRevision: "json-v1",
    outputSchemaRevision: "json-v1",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    consent: { family: "plugin", capability: "tool.invoke" },
  },
});

const panel = (index: number): PresentationDelivery =>
  ({
    deliveryId: `delivery-${index}`,
    registrationId: `registration:view:${index}`,
    occurrence: { identity, instance: { profileId: "profile" } },
    delivery: {
      kind: "panel",
      view: {
        target: { identity, operationId: "operation" },
        execution: {
          profileId: "profile",
          configRevision: "config",
          generation: "generation",
          runId: "run",
        },
        scope: {
          pluginId: `plugin${index}`,
          pluginGeneration: "generation",
          viewId: `view${index}`,
          viewRevision: "revision",
        },
        requiredInteractions: ["text", "group", "button"],
        fallback: { kind: "text", text: "panel" },
        root: {
          kind: "group",
          nodeId: "root",
          label: "Panel",
          children: [
            { kind: "text", nodeId: "body", text: "t".repeat(20000) },
            { kind: "button", nodeId: "go", label: "Go" },
          ],
        },
      },
    },
  }) as unknown as PresentationDelivery;

const noop = (): void => undefined;

/** A notification has no controls, so it carries no view binding. */
const notice = (index: number, key: ContributionRecord["key"]): PresentationDelivery =>
  ({
    deliveryId: `notice-${index}`,
    registrationId: `registration:notice:${index}`,
    occurrence: { identity, instance: { profileId: "profile" } },
    delivery: {
      kind: "notification",
      target: { identity, operationId: null },
      execution: {
        profileId: "profile",
        configRevision: "config",
        generation: "generation",
        runId: null,
      },
      key,
      severity: "info",
      text: "done",
    },
  }) as unknown as PresentationDelivery;

function serve(
  records: readonly ContributionRecord[],
  deliveries: readonly PresentationDelivery[],
) {
  let changed = noop;
  const dispatcher = {
    registry: { revision: "registry", subscribe: () => () => undefined, discover: () => records },
    discover: () => records,
  } as unknown as PluginCommandDispatcher;
  const presentation = {
    subscribe: (listener: () => void) => {
      changed = listener;
      return () => undefined;
    },
    subscribeDelivery: () => () => undefined,
    snapshot: () => deliveries,
  } as unknown as PluginPresentationBackend;
  const joiner = new AttachmentContributions(
    dispatcher,
    presentation,
    portableContributionMode,
    () => "config",
  );
  const sent: Uint8Array[] = [];
  joiner.attach("connection", "attachment", identity, "profile", (frame) => {
    sent.push(frame);
    return true;
  });
  const frames: number[] = [];
  const client = createPluginClient(
    {
      async sendFrame(frame) {
        const request = parsePublicRequest(frame, undefined, context);
        if (request.method !== "client.contributions.snapshot") throw new Error("snapshot only");
        const result = encodePublicResult(
          request.method,
          request.id,
          joiner.snapshot(
            "connection",
            "attachment",
            request.params.richKinds,
            request.params.page,
          ),
          undefined,
          context,
        );
        frames.push(result.byteLength);
        return result;
      },
      onFrame: () => () => undefined,
      async close() {},
    },
    portableContributionMode,
  );
  return { joiner, client, sent, frames, changed: () => changed() };
}

it("reads every record and view of 18 plugins through frames that each fit the limit", async () => {
  const records = Array.from({ length: 18 }, (_unused, plugin) =>
    Array.from({ length: 8 }, (_tool, tool) => record(`plugin${plugin}`, tool)),
  ).flat();
  const deliveries = [
    panel(0),
    notice(0, (records[0] as ContributionRecord).key),
    panel(1),
    panel(2),
  ];
  const { client, frames } = serve(records, deliveries);
  const read = await client.contributionSnapshot("attachment");
  expect(read.snapshot.records.map((item) => item.registrationId)).toEqual(
    records.map((item) => item.registrationId),
  );
  expect(read.snapshot.deliveries.map((item) => item.deliveryId)).toEqual(
    deliveries.map((item) => item.deliveryId),
  );
  expect(read.viewBindings).toHaveLength(3); // the notification has none
  expect(frames.length).toBeGreaterThan(3);
  expect(Math.max(...frames)).toBeLessThanOrEqual(portableContributionMode.limits.frameBytes);
});

it("sends a registry that fits one frame as a notification and a larger one as a repair", () => {
  const small = serve([record("one", 0)], [panel(0)]);
  small.joiner.subscribe("connection", "attachment");
  small.changed();
  expect(parsePublicNotification(small.sent[0] as Uint8Array, undefined, context).method).toBe(
    "runtime.contributions.changed",
  );
  const records = Array.from({ length: 80 }, (_, index) => record("big", index));
  const large = serve(records, [panel(0)]);
  large.joiner.subscribe("connection", "attachment");
  large.changed();
  expect(parsePublicNotification(large.sent[0] as Uint8Array, undefined, context).method).toBe(
    "runtime.session.repair",
  );
});

it("serves an empty page past the end and refuses a later page before a first read", async () => {
  const { joiner } = serve([record("one", 0)], []);
  expect(() => joiner.snapshot("connection", "attachment", undefined, 1)).toThrow("stale-target");
  joiner.snapshot("connection", "attachment");
  expect(joiner.snapshot("connection", "attachment", undefined, 5).snapshot.records).toEqual([]);
});

// A client attaches anew for each session it shows and after each repair; a runtime that kept an
// ended attachment held its whole plan (about 0.4 MB at 40 plugins) until the connection closed.
it("frees an attachment's plan when its subscription ends, also after a repair", () => {
  const records = Array.from({ length: 80 }, (_, index) => record("big", index));
  const { joiner, sent, changed } = serve(records, [panel(0)]);
  // Every request attaches first, as the runtime's dispatch does.
  const attach = (attachmentId: string) =>
    joiner.attach("connection", attachmentId, identity, "profile", (frame) => {
      sent.push(frame);
      return true;
    });
  // One long-lived connection switching sessions: each switch reads a plan, then ends it.
  const switches = Array.from({ length: 20 }, (_, index) => `switch-${index}`);
  for (const attachmentId of switches) {
    attach(attachmentId);
    const { subscriptionId } = joiner.subscribe("connection", attachmentId);
    joiner.snapshot("connection", attachmentId);
    expect(joiner.snapshot("connection", attachmentId, undefined, 1).snapshot.records).not.toEqual(
      [],
    );
    expect(joiner.unsubscribeConnection("connection", subscriptionId).status).toBe("unsubscribed");
  }
  for (const attachmentId of switches)
    expect(() => joiner.snapshot("connection", attachmentId, undefined, 1)).toThrow(
      "attachment is not authorized",
    );

  const repaired = joiner.subscribe("connection", "attachment");
  joiner.snapshot("connection", "attachment");
  changed();
  expect(parsePublicNotification(sent.at(-1) as Uint8Array, undefined, context).method).toBe(
    "runtime.session.repair",
  );
  expect(joiner.unsubscribeConnection("connection", repaired.subscriptionId).status).toBe(
    "unsubscribed",
  );
  expect(() => joiner.snapshot("connection", "attachment", undefined, 1)).toThrow(
    "attachment is not authorized",
  );
  expect(joiner.unsubscribeConnection("connection", repaired.subscriptionId).status).toBe(
    "already-unsubscribed",
  );
});

// The protocol lets a client subscribe the same attachment again after a repair; the ended
// subscription's late unsubscribe must not free the attachment the new one now reads.
it("keeps a resubscribed attachment when the repaired subscription unsubscribes late", () => {
  const records = Array.from({ length: 80 }, (_, index) => record("big", index));
  const { joiner, sent, changed } = serve(records, [panel(0)]);
  const ended = joiner.subscribe("connection", "attachment");
  joiner.snapshot("connection", "attachment");
  changed();
  expect(parsePublicNotification(sent.at(-1) as Uint8Array, undefined, context).method).toBe(
    "runtime.session.repair",
  );
  const live = joiner.subscribe("connection", "attachment");
  expect(joiner.unsubscribeConnection("connection", ended.subscriptionId).status).toBe(
    "already-unsubscribed",
  );
  expect(joiner.snapshot("connection", "attachment", undefined, 1).snapshot.records).not.toEqual(
    [],
  );
  expect(joiner.unsubscribeConnection("connection", live.subscriptionId).status).toBe(
    "unsubscribed",
  );
});

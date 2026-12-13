import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { ContributionRecord } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import {
  encodePublicResult,
  parsePublicNotification,
  parsePublicRequest,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import type { PublicResult } from "../../../../packages/protocol/src/public-session-methods.ts";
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

/** A runtime's contributions behind one connection, read by the real client over real frames. */
function serve(
  initial: readonly ContributionRecord[],
  deliveries: readonly PresentationDelivery[],
) {
  let records = initial;
  let changed = noop;
  const dispatcher = {
    registry: {
      revision: "registry",
      subscribe: () => () => undefined,
      discover: () => records,
    },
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
  const listeners = new Set<(frame: Uint8Array) => void>();
  // `refuses` names a notification the connection fails to carry, as a full or closing socket does.
  const link: { refuses?: string; tried: string[] } = { tried: [] };
  const send = (frame: Uint8Array): boolean => {
    const { method } = parsePublicNotification(frame, undefined, context);
    link.tried.push(method);
    if (method === link.refuses) return false;
    sent.push(frame);
    for (const listener of listeners) listener(frame);
    return true;
  };
  joiner.attach("connection", "attachment", identity, "profile", send);
  const frames: number[] = [];
  const client = createPluginClient(
    {
      async sendFrame(frame) {
        const request = parsePublicRequest(frame, undefined, context);
        if (request.method === "client.session.subscribe") {
          joiner.attach("connection", request.params.attachmentId, identity, "profile", send);
          return encodePublicResult(
            request.method,
            request.id,
            joiner.subscribe("connection", request.params.attachmentId),
          );
        }
        if (request.method === "client.session.unsubscribe")
          return encodePublicResult(
            request.method,
            request.id,
            joiner.unsubscribeConnection("connection", request.params.subscriptionId),
          );
        if (request.method !== "client.contributions.snapshot") throw new Error("unexpected call");
        const result = encodePublicResult(
          request.method,
          request.id,
          joiner.snapshot(
            "connection",
            request.params.attachmentId,
            request.params.richKinds,
            request.params.page,
          ),
          undefined,
          context,
        );
        frames.push(result.byteLength);
        return result;
      },
      onFrame(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      async close() {},
    },
    portableContributionMode,
  );
  const methods = () =>
    sent.map((frame) => parsePublicNotification(frame, undefined, context).method);
  return {
    joiner,
    client,
    sent,
    frames,
    link,
    methods,
    changed: () => changed(),
    replace: (next: readonly ContributionRecord[]) => {
      records = next;
      changed();
    },
  };
}

const big = (count: number, tag = "big") =>
  Array.from({ length: count }, (_, index) => record(tag, index));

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

// A paged registry used to be repaired here; a repaired client attaches anew, which itself moves the registry, so a paged registry was repaired about every 4 s, idle.
it("sends a one-frame registry as a change and a paged one as stale, read again in full", async () => {
  const small = serve([record("one", 0)], [panel(0)]);
  small.joiner.subscribe("connection", "attachment");
  small.changed();
  expect(small.methods()).toEqual(["runtime.contributions.changed"]);

  const large = serve(big(80), [panel(0)]);
  const received: PublicResult<"client.contributions.snapshot">[] = [];
  const errors: unknown[] = [];
  const stop = await large.client.subscribeContributions(
    { attachmentId: "live", identity, afterCursor: "0" },
    (replacement) => received.push(replacement),
    (error) => errors.push(error),
  );
  const grown = [...big(80), ...big(10, "late")];
  large.replace(grown);
  expect(large.methods()).toEqual(["runtime.contributions.stale"]);
  await vi.waitFor(() => expect(received).toHaveLength(2));
  const fresh = await large.client.contributionSnapshot("live");
  const reread = received[1] as PublicResult<"client.contributions.snapshot">;
  expect(reread.snapshot.records.map((item) => item.registrationId)).toEqual(
    grown.map((item) => item.registrationId),
  );
  expect({ ...reread.snapshot, cursor: null }).toEqual({ ...fresh.snapshot, cursor: null });
  expect(errors).toEqual([]);
  // Still subscribed: the next move is told too, and the subscription ends normally.
  large.replace(big(81));
  expect(large.methods()).toEqual(["runtime.contributions.stale", "runtime.contributions.stale"]);
  await stop();
  expect(large.joiner.unsubscribeConnection("connection", "unknown").status).toBe(
    "already-unsubscribed",
  );
});

it("tells a paged registry stale once per change, not again for the same registry or its read", async () => {
  const { joiner, client, changed, methods, replace } = serve(big(80), [panel(0)]);
  joiner.subscribe("connection", "attachment");
  replace(big(81));
  changed();
  expect(methods()).toEqual(["runtime.contributions.stale"]);
  await client.contributionSnapshot("attachment");
  changed();
  expect(methods()).toEqual(["runtime.contributions.stale"]);
  replace(big(82));
  expect(methods()).toEqual(["runtime.contributions.stale", "runtime.contributions.stale"]);
});

it("still repairs a subscription whose notice cannot be sent or encoded", () => {
  const paged = serve(big(80), [panel(0)]);
  paged.joiner.subscribe("connection", "attachment");
  paged.link.refuses = "runtime.contributions.stale";
  paged.replace(big(81));
  expect(paged.link.tried).toEqual(["runtime.contributions.stale", "runtime.session.repair"]);

  const one = serve([record("one", 0)], []);
  one.joiner.subscribe("connection", "attachment");
  const oversized = record("huge", 0);
  one.replace([
    {
      ...oversized,
      descriptor: { ...oversized.descriptor, description: "d".repeat(70000) },
    } as ContributionRecord,
  ]);
  expect(one.methods()).toEqual(["runtime.session.repair"]);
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
  const { joiner, sent, replace, link } = serve(big(80), [panel(0)]);
  link.refuses = "runtime.contributions.stale";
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
  replace(big(81));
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
  const { joiner, sent, replace, link } = serve(big(80), [panel(0)]);
  link.refuses = "runtime.contributions.stale";
  const ended = joiner.subscribe("connection", "attachment");
  joiner.snapshot("connection", "attachment");
  replace(big(81));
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

it("tells a paged registry stale for a one-byte change, not for an equal copy", () => {
  const { joiner, methods, replace } = serve(big(80), [panel(0)]);
  joiner.subscribe("connection", "attachment");
  joiner.snapshot("connection", "attachment");
  replace(big(80));
  expect(methods()).toEqual([]);
  const touched = big(80);
  const last = touched[79] as ContributionRecord;
  touched[79] = {
    ...last,
    descriptor: { ...last.descriptor, description: `${"d".repeat(999)}e` },
  } as ContributionRecord;
  replace(touched);
  expect(methods()).toEqual(["runtime.contributions.stale"]);
  replace(touched.map((item) => structuredClone(item)));
  expect(methods()).toEqual(["runtime.contributions.stale"]);
});

// Every window keeps what it was last sent; at 40 plugins that registry text was 1 MB a window.
it("keeps a paged registry it has read without holding its text per attachment", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const { joiner } = serve(big(400), []);
  const used = () => {
    collect();
    return process.memoryUsage().heapUsed;
  };
  const before = used();
  for (let index = 0; index < 20; index += 1) {
    joiner.attach("connection", `window-${index}`, identity, "profile", () => true);
    joiner.subscribe("connection", `window-${index}`);
    joiner.snapshot("connection", `window-${index}`);
  }
  // The registry's text is about 600 KB, so twenty kept copies would be about 12 MB.
  expect(used() - before).toBeLessThan(4_000_000);
});

import { expect, it } from "vitest";
import {
  decodeNotificationPayload,
  decodeNotificationSnapshot,
  encodeNotificationPayload,
  encodeNotificationSnapshot,
  fitsNotificationEnvelope,
  isNotificationPayload,
  isNotificationSnapshot,
  negotiateNotificationClient,
  supportsNotificationHost,
  validateNotificationDeliveryResult,
  validateNotificationHostPayload,
  validateNotificationClientPayload,
  validateNotificationPayload,
  validateNotificationSnapshot,
  type NotificationClientFeature,
  type NotificationClientHandshake,
  type NotificationClientMode,
  type NotificationDeliveryStatus,
  type NotificationIntent,
  type NotificationSource,
  type NotificationSnapshot,
  type NotificationTerminalNotice,
} from "../src/protocol.ts";

const source: NotificationSource = {
  eventId: "e",
  revision: "r",
  identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
  origin: {
    kind: "run",
    execution: { profileId: "p", runId: "r", generation: "g", configRevision: "c" },
    submissionId: "s",
  },
  kind: "approval.waiting",
  relatedId: "approval",
  state: "pending",
};
const intent: NotificationIntent = {
  deliveryId: "d",
  source,
  packageInstanceId: "i",
  packageGeneration: "package-g",
  policyRevision: "p",
  channel: "native",
  destinationRevision: null,
  priority: "normal",
  title: "Approval requested",
  body: "Open the approval view",
};
const features: readonly NotificationClientFeature[] = [
  "contribution.registry.v1",
  "contribution.portable.v1",
  "contribution.observers.v1",
  "contribution.hooks.v1",
  "contribution.metadata.v1",
  "contribution.workflow-reviewer.v1",
  "contribution.ui-composition.v1",
  "notification.delivery.v1",
];
const mode: NotificationClientMode = {
  protocol: { major: 1, minor: 2 },
  features,
  interactions: ["text"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
const offer: NotificationClientHandshake = {
  protocols: [{ major: 1, minor: 2 }],
  requiredFeatures: features,
  optionalFeatures: [],
  requiredInteractions: ["text"],
  optionalInteractions: [],
  limits: mode.limits,
};
function notice(index: number): NotificationTerminalNotice {
  return {
    deliveryId: `n${index}`,
    source: { ...source, eventId: `e${index}` },
    policyRevision: "p",
    priority: "normal",
    title: "",
    body: "",
  };
}
function status(index: number): NotificationDeliveryStatus {
  return {
    deliveryId: `n${index}`,
    sourceEventId: `e${index}`,
    channel: "terminal",
    status: "submitted",
    reason: "none",
  };
}
function fields(notices: number, statuses: number) {
  return {
    notificationNotices: Array.from({ length: notices }, (_, index) => notice(index)),
    notificationStatuses: Array.from({ length: statuses }, (_, index) => status(index)),
  };
}
function snapshot(
  notices: number,
  statuses: number,
  records = 1,
  deliveries = 1,
): NotificationSnapshot {
  return {
    identity: source.identity,
    cursor: { streamId: "stream", sequence: "0" },
    registryRevision: "registry",
    configRevision: "config",
    records: Array.from(
      { length: records },
      (_, index): NotificationSnapshot["records"][number] => ({
        key: {
          origin: "local",
          packageId: "notices",
          contributionId: `notice${index}`,
          generation: "package-g",
        },
        package: {
          origin: "local",
          id: "notices",
          version: { major: 1, minor: 0, patch: 0 },
          digest: "digest",
        },
        registrationId: `registration${index}`,
        revision: "r",
        state: "described",
        descriptor: {
          kind: "notification",
          contributionId: `notice${index}`,
          severity: "info",
          fallback: { kind: "text", text: "Ready" },
        },
      }),
    ),
    deliveries: Array.from(
      { length: deliveries },
      (_, index): NotificationSnapshot["deliveries"][number] => ({
        deliveryId: `inherited${index}`,
        delivery: {
          kind: "notification",
          target: { identity: source.identity, operationId: "operation" },
          execution: { profileId: "p", runId: "r", generation: "g", configRevision: "c" },
          key: {
            origin: "local",
            packageId: "notices",
            contributionId: "notice0",
            generation: "package-g",
          },
          severity: "info",
          text: "Ready",
        },
      }),
    ),
    ...fields(notices, statuses),
  };
}

it("notification codecs accept bounded native intent and reject invented scope", () => {
  const encoded = encodeNotificationPayload("deliverParams", {
    instanceId: "i",
    remainingMs: 5000,
    intent,
  });
  expect(decodeNotificationPayload("deliverParams", encoded)).toEqual({
    instanceId: "i",
    remainingMs: 5000,
    intent,
  });
  expect(isNotificationPayload("intent", { ...intent, scope: { operationId: "invented" } })).toBe(
    false,
  );
  expect(
    isNotificationPayload("deliverParams", { instanceId: "foreign", remainingMs: 5000, intent }),
  ).toBe(false);
  expect(isNotificationPayload("intent", { ...intent, channel: "external" })).toBe(false);
  expect(
    isNotificationPayload("intent", {
      ...intent,
      channel: "external",
      destinationRevision: "destination-r",
    }),
  ).toBe(true);
  expect(
    isNotificationPayload("source", {
      ...source,
      kind: "run.completed",
      state: "completed",
      relatedId: "s",
    }),
  ).toBe(true);
  expect(
    isNotificationPayload("source", { ...source, kind: "run.completed", state: "completed" }),
  ).toBe(false);
  expect(
    isNotificationPayload("source", {
      ...source,
      origin: { kind: "session", profileId: "p", configRevision: "c" },
    }),
  ).toBe(false);
  const session = {
    ...source,
    origin: { kind: "session", profileId: "p", configRevision: "c" },
    kind: "session.opened",
    relatedId: null,
    state: "completed",
  };
  expect(isNotificationPayload("source", session)).toBe(true);
  expect(isNotificationPayload("source", { ...session, relatedId: "invented" })).toBe(false);
  const policy = {
    revision: "r",
    profileId: "p",
    triggers: ["approval.waiting"],
    channels: ["native"],
    priority: "normal",
    quietHours: { timeZone: "America/New_York", startMinute: 1380, endMinute: 420 },
    externalDestinationId: null,
  };
  expect(isNotificationPayload("policy", policy)).toBe(true);
  expect(isNotificationPayload("policy", { ...policy, channels: ["external"] })).toBe(false);
  expect(
    isNotificationPayload("policy", {
      ...policy,
      triggers: ["approval.waiting", "approval.waiting"],
    }),
  ).toBe(false);
  expect(
    isNotificationPayload("policy", {
      ...policy,
      quietHours: { ...policy.quietHours, timeZone: "not/a-zone" },
    }),
  ).toBe(false);
  expect(
    isNotificationPayload("receiptParams", {
      attachmentId: "a",
      receipt: { deliveryId: "d", attachmentId: "a", status: "accepted" },
    }),
  ).toBe(true);
  expect(
    isNotificationPayload("receiptParams", {
      attachmentId: "b",
      receipt: { deliveryId: "d", attachmentId: "a", status: "accepted" },
    }),
  ).toBe(false);
});

it("old host and registry peers receive no notification fields", () => {
  for (const minor of [0, 1] as const) {
    const oldFeatures = minor === 0 ? features.slice(0, 2) : features.slice(0, 7);
    const old: NotificationClientMode = {
      ...mode,
      protocol: { major: 1, minor },
      features: oldFeatures,
    };
    const offered = { ...offer, protocols: [{ major: 1, minor }], requiredFeatures: oldFeatures };
    const selected = negotiateNotificationClient(offered, old, "client");
    expect(selected).toEqual({ status: "selected", mode: old });
    expect(() => validateNotificationClientPayload("snapshotFields", fields(1, 1), old)).toThrow(
      SyntaxError,
    );
    expect(() =>
      validateNotificationClientPayload(
        "event",
        { kind: "notification.notice", notice: notice(0) },
        old,
      ),
    ).toThrow(SyntaxError);
    expect(
      supportsNotificationHost({
        protocol: { major: 1, minor },
        features: ["host.supervision.v1", "notification.delivery.v1"],
      }),
    ).toBe(false);
    expect(
      negotiateNotificationClient(
        { ...offered, requiredFeatures: [...oldFeatures, "notification.delivery.v1"] },
        old,
        "client",
      ).status,
    ).toBe("rejected");
  }
  expect(
    supportsNotificationHost({
      protocol: { major: 1, minor: 2 },
      features: ["host.supervision.v1", "notification.delivery.v1"],
    }),
  ).toBe(true);
  expect(
    supportsNotificationHost({
      protocol: { major: 1, minor: 2 },
      features: ["notification.delivery.v1"],
    }),
  ).toBe(false);
  const params = { instanceId: "i", remainingMs: 5000, intent };
  expect(
    validateNotificationHostPayload("deliverParams", params, {
      protocol: { major: 1, minor: 2 },
      features: ["host.supervision.v1", "notification.delivery.v1"],
    }),
  ).toEqual(params);
  expect(() =>
    validateNotificationHostPayload("deliverParams", params, {
      protocol: { major: 1, minor: 1 },
      features: ["host.supervision.v1"],
    }),
  ).toThrow(SyntaxError);
  expect(() =>
    validateNotificationClientPayload("snapshotFields", fields(1, 1), {
      ...mode,
      features: features.slice(0, 7),
    }),
  ).toThrow(SyntaxError);
});

it("notification result distinguishes submitted from unknown", () => {
  const submitted = {
    instanceId: "i",
    deliveryId: "d",
    status: "submitted",
    reason: "none",
  } as const;
  expect(
    decodeNotificationPayload("result", encodeNotificationPayload("result", submitted)),
  ).toEqual(submitted);
  expect(
    validateNotificationPayload("result", { ...submitted, status: "unknown", reason: "transport" })
      .status,
  ).toBe("unknown");
  expect(isNotificationPayload("result", { ...submitted, status: "displayed" })).toBe(false);
  expect(isNotificationPayload("result", { ...submitted, reason: "permission-denied" })).toBe(
    false,
  );
  expect(
    isNotificationPayload("result", {
      ...submitted,
      status: "failed",
      reason: "permission-denied",
    }),
  ).toBe(true);
  expect(
    isNotificationPayload("result", { ...submitted, status: "cancelled", reason: "cancelled" }),
  ).toBe(true);
  const params = { instanceId: "i", remainingMs: 5000, intent };
  expect(validateNotificationDeliveryResult(submitted, params)).toEqual(submitted);
  expect(() =>
    validateNotificationDeliveryResult({ ...submitted, instanceId: "foreign" }, params),
  ).toThrow(SyntaxError);
  expect(() =>
    validateNotificationDeliveryResult({ ...submitted, deliveryId: "other" }, params),
  ).toThrow(SyntaxError);
  expect(
    isNotificationPayload("cancelParams", { instanceId: "i", deliveryId: "d", reason: "disposed" }),
  ).toBe(true);
  expect(
    isNotificationPayload("cancelResult", {
      instanceId: "i",
      deliveryId: "d",
      status: "already-terminal",
    }),
  ).toBe(true);
});

it("notification client negotiates all seven adopted features plus notifications", () => {
  expect(negotiateNotificationClient(offer, mode, "client")).toEqual({ status: "selected", mode });
  const withoutRegistry = { ...offer, requiredFeatures: ["notification.delivery.v1"] };
  expect(negotiateNotificationClient(withoutRegistry, mode, "client")).toEqual({
    status: "rejected",
    reason: "unsupported-required-feature",
  });
  expect(
    negotiateNotificationClient(
      {
        ...offer,
        requiredFeatures: ["contribution.registry.v1", "contribution.ui-composition.v1"],
      },
      mode,
      "client",
    ),
  ).toEqual({ status: "rejected", reason: "unsupported-required-feature" });
  expect(
    negotiateNotificationClient(
      { ...offer, optionalFeatures: ["notification.delivery.v1"] },
      mode,
      "client",
    ).status,
  ).toBe("rejected");
  expect(
    negotiateNotificationClient(
      { ...offer, limits: { ...offer.limits, collectionEntries: 7 } },
      mode,
      "client",
    ).status,
  ).toBe("rejected");
});

it("notification client refuses an unavailable required delivery feature", () => {
  const available = { ...mode, features: features.slice(0, 7) };
  expect(
    negotiateNotificationClient(
      { ...offer, requiredFeatures: features.slice(0, 7) },
      available,
      "client",
    ),
  ).toEqual({ status: "selected", mode: available });
  expect(negotiateNotificationClient(offer, available, "client")).toEqual({
    status: "rejected",
    reason: "unsupported-required-feature",
  });
  expect(
    negotiateNotificationClient(
      {
        ...offer,
        requiredFeatures: features.slice(0, 7),
        optionalFeatures: ["notification.delivery.v1"],
      },
      available,
      "client",
    ),
  ).toEqual({ status: "selected", mode: available });
});

it("notification snapshot accepts seventeen fitting notices and statuses", () => {
  const value = snapshot(17, 17, 17, 17);
  expect(decodeNotificationSnapshot(encodeNotificationSnapshot(value, mode), mode)).toEqual(value);
  expect(validateNotificationSnapshot(value, mode)).toEqual(value);
  expect(
    isNotificationSnapshot(
      {
        ...value,
        records: [
          { ...value.records[0], package: { ...value.records[0]?.package, id: "foreign" } },
        ],
      },
      mode,
    ),
  ).toBe(false);
  expect(
    isNotificationSnapshot({ ...value, cursor: { streamId: "stream", sequence: "01" } }, mode),
  ).toBe(false);
  expect(
    isNotificationSnapshot(
      { ...value, deliveries: [{ deliveryId: "bad", delivery: { kind: "panel", view: {} } }] },
      mode,
    ),
  ).toBe(false);
  const registry = {
    ...mode,
    features: ["contribution.registry.v1", "notification.delivery.v1"] as const,
  };
  expect(isNotificationSnapshot({ ...value, deliveries: [] }, registry)).toBe(true);
  expect(isNotificationSnapshot(value, registry)).toBe(false);
  const first = value.records[0];
  if (!first) throw new Error("missing record fixture");
  const provider = {
    ...first,
    descriptor: {
      kind: "provider",
      contributionId: first.key.contributionId,
      label: "Provider",
      family: "responses",
      capabilities: [{ name: "text-output", status: "unknown" }],
      adapterContract: "provider.normalized.v1",
      prepare: {
        id: "prepare",
        inputContract: "provider.prepare.input.v1",
        outputContract: "provider.prepare.output.v1",
      },
      complete: {
        id: "complete",
        inputContract: "provider.complete.input.v1",
        outputContract: "provider.complete.output.v1",
      },
      models: [
        { id: "model", label: "Model", contextTokens: 4096, maxOutputTokens: 1024, efforts: [] },
      ],
    },
  };
  expect(isNotificationSnapshot({ ...value, records: [provider] }, mode)).toBe(true);
  expect(
    isNotificationSnapshot(
      { ...value, records: [provider] },
      { ...mode, features: mode.features.filter((item) => item !== "contribution.metadata.v1") },
    ),
  ).toBe(false);
});

it("notification snapshot accepts sixty four fitting notices", () => {
  const value = snapshot(64, 0);
  expect(decodeNotificationSnapshot(encodeNotificationSnapshot(value, mode), mode)).toEqual(value);
  expect(() => validateNotificationSnapshot(snapshot(65, 0), mode)).toThrow(SyntaxError);
  expect(
    isNotificationSnapshot({ ...value, notificationNotices: [notice(0), notice(0)] }, mode),
  ).toBe(false);
  expect(
    isNotificationSnapshot(
      { ...value, identity: { ...value.identity, sessionId: "foreign" } },
      mode,
    ),
  ).toBe(false);
  const foreignNotice = {
    ...notice(0),
    source: { ...source, identity: { ...source.identity, sessionId: "foreign" } },
  };
  expect(isNotificationSnapshot({ ...value, notificationNotices: [foreignNotice] }, mode)).toBe(
    false,
  );
});

it("notification snapshot accepts one hundred twenty eight fitting statuses", () => {
  const value = snapshot(0, 128);
  expect(decodeNotificationSnapshot(encodeNotificationSnapshot(value, mode), mode)).toEqual(value);
  expect(() => validateNotificationSnapshot(snapshot(0, 129), mode)).toThrow(SyntaxError);
  expect(isNotificationSnapshot(snapshot(0, 0, 128), mode)).toBe(true);
  expect(isNotificationSnapshot(snapshot(0, 0, 129), mode)).toBe(false);
  expect(isNotificationSnapshot(snapshot(0, 0, 1, 128), mode)).toBe(true);
  expect(isNotificationSnapshot(snapshot(0, 0, 1, 129), mode)).toBe(false);
});

it("notification snapshot refuses negotiated collection and byte overflow", () => {
  const complete = snapshot(17, 17);
  const frame = encodeNotificationSnapshot(complete, mode);
  const fittingMode = {
    ...mode,
    limits: { ...mode.limits, frameBytes: frame.byteLength, collectionEntries: 17 },
  };
  expect(decodeNotificationSnapshot(frame, fittingMode)).toEqual(complete);
  expect(() =>
    decodeNotificationSnapshot(frame, {
      ...fittingMode,
      limits: { ...fittingMode.limits, frameBytes: frame.byteLength - 1 },
    }),
  ).toThrow(SyntaxError);
  expect(isNotificationSnapshot(snapshot(18, 17), fittingMode)).toBe(false);
  expect(
    isNotificationSnapshot(complete, { ...mode, limits: { ...mode.limits, nesting: 4 } }),
  ).toBe(false);
  expect(isNotificationSnapshot(complete, { ...mode, features: features.slice(0, 7) })).toBe(false);
  expect(isNotificationSnapshot(complete, { ...mode, protocol: { major: 1, minor: 1 } })).toBe(
    false,
  );
  const envelope = {
    protocol: "sypi.contribution",
    version: mode.protocol,
    channelId: "channel",
    jsonrpc: "2.0",
    id: "c:snapshot",
    result: { snapshot: complete, viewBindings: [] },
  };
  expect(fitsNotificationEnvelope(envelope, mode)).toBe(true);
  expect(fitsNotificationEnvelope(envelope, fittingMode)).toBe(false);
  const envelopeBytes = Buffer.byteLength(JSON.stringify(envelope)) + 1;
  expect(
    fitsNotificationEnvelope(envelope, {
      ...mode,
      limits: { ...mode.limits, frameBytes: envelopeBytes },
    }),
  ).toBe(true);
  expect(
    fitsNotificationEnvelope(envelope, {
      ...mode,
      limits: { ...mode.limits, frameBytes: envelopeBytes - 1 },
    }),
  ).toBe(false);
  const value = fields(17, 17);
  const encoded = encodeNotificationPayload("snapshotFields", value);
  const size = Buffer.byteLength(encoded);
  const limits = { frameBytes: size, nesting: 16, collectionEntries: 17 };
  expect(decodeNotificationPayload("snapshotFields", encoded, limits)).toEqual(value);
  expect(() =>
    decodeNotificationPayload("snapshotFields", encoded, { ...limits, frameBytes: size - 1 }),
  ).toThrow(SyntaxError);
  expect(() => decodeNotificationPayload("snapshotFields", ` ${encoded}`, limits)).toThrow(
    SyntaxError,
  );
  expect(() => validateNotificationPayload("snapshotFields", fields(18, 17), limits)).toThrow(
    SyntaxError,
  );
  expect(() =>
    validateNotificationPayload("snapshotFields", value, { ...limits, nesting: 3 }),
  ).toThrow(SyntaxError);
  expect(isNotificationPayload("intent", { ...intent, title: "é".repeat(65) })).toBe(false);
  expect(isNotificationPayload("intent", { ...intent, title: "é".repeat(64) })).toBe(true);
  expect(isNotificationPayload("intent", { ...intent, body: "\ud800" })).toBe(false);
  expect(() => decodeNotificationPayload("result", new Uint8Array([0xc0, 0xaf]))).toThrow(
    SyntaxError,
  );
  expect(() =>
    decodeNotificationPayload("receiptResult", '{"status":"stale","status":"recorded"}'),
  ).toThrow(SyntaxError);
  expect(isNotificationPayload("snapshotFields", { ...value, records: [] })).toBe(false);
  let accessed = false;
  const accessor = {
    ...intent,
    get body() {
      accessed = true;
      return "unexpected";
    },
  };
  expect(isNotificationPayload("intent", accessor)).toBe(false);
  expect(accessed).toBe(false);
  expect(
    isNotificationPayload(
      "intent",
      new Proxy(intent, {
        get() {
          throw new Error("trap");
        },
      }),
    ),
  ).toBe(false);
});

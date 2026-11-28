import { toUSVString } from "node:util";
import { parseControlFrame } from "sypi/sdk/protocol";
import {
  captureContributionData,
  fitsContributionEnvelope,
  negotiateContributions,
  type ContributionFeature,
  type ContributionHandshake,
  type ContributionInteraction,
  type ContributionLimits,
  type ContributionMode,
  type ContributionNegotiation,
  captureContributionSnapshotBase,
  type ContributionSnapshot,
} from "sypi/sdk/contributions";

// Shape and capability evidence only; none of these values grants delivery authority.
type Check<T> = (value: unknown) => T;
type Value<C> = C extends Check<infer T> ? T : never;
function invalid(): never {
  throw new SyntaxError("invalid notification payload");
}
function text(max: number, min = 0): Check<string> {
  return (value) =>
    typeof value === "string" &&
    value === toUSVString(value) &&
    Buffer.byteLength(value) >= min &&
    Buffer.byteLength(value) <= max
      ? value
      : invalid();
}
const id = text(256, 1);
function integer(min: number, max: number): Check<number> {
  return (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
      ? value
      : invalid();
}
function choice<const T extends readonly string[]>(...values: T): Check<T[number]> {
  return (value) =>
    typeof value === "string" && values.some((item) => item === value)
      ? (value as T[number])
      : invalid();
}
function nullable<T>(check: Check<T>): Check<T | null> {
  return (value) => (value === null ? null : check(value));
}
function object<const S extends Record<string, Check<unknown>>>(
  fields: S,
): Check<{
  readonly [K in keyof S]: Value<S[K]>;
}> {
  return (value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
    const input = value as Record<string, unknown>;
    const names = Object.keys(fields);
    if (
      Object.keys(input).length !== names.length ||
      names.some((name) => !Object.hasOwn(input, name))
    )
      return invalid();
    const result: Record<string, unknown> = {};
    for (const name of names) {
      const check = fields[name];
      if (!check) return invalid();
      result[name] = check(input[name]);
    }
    return result as { readonly [K in keyof S]: Value<S[K]> };
  };
}
function list<T>(check: Check<T>, cap: number, unique = false): Check<readonly T[]> {
  return (value) => {
    if (!Array.isArray(value) || value.length > cap) return invalid();
    const result = value.map((item: unknown) => check(item));
    if (unique && new Set(result).size !== result.length) return invalid();
    return result;
  };
}
const sourceKind = choice(
  "approval.waiting",
  "compaction.waiting",
  "run.completed",
  "run.failed",
  "run.blocked",
  "child.finished",
  "child.failed",
  "session.opened",
  "session.closed",
  "session.attached",
  "session.detached",
);
const priority = choice("low", "normal", "high");
const channel = choice("terminal", "native", "external");
const identity = object({ runtimeId: id, historyId: id, sessionId: id });
const execution = object({ profileId: id, runId: id, generation: id, configRevision: id });
const runOrigin = object({ kind: choice("run"), execution, submissionId: id });
const sessionOrigin = object({ kind: choice("session"), profileId: id, configRevision: id });
const origin: Check<Value<typeof runOrigin> | Value<typeof sessionOrigin>> = (value) => {
  if (value !== null && typeof value === "object" && "kind" in value && value.kind === "run")
    return runOrigin(value);
  return sessionOrigin(value);
};
const sourceShape = object({
  eventId: id,
  revision: id,
  identity,
  origin,
  kind: sourceKind,
  relatedId: nullable(id),
  state: choice("pending", "completed", "failed", "cancelled", "unknown"),
});
const source: typeof sourceShape = (input) => {
  const value = sourceShape(input);
  if (value.kind.startsWith("session.")) {
    if (value.origin.kind !== "session" || value.relatedId !== null || value.state !== "completed")
      return invalid();
  } else {
    if (value.origin.kind !== "run" || value.relatedId === null) return invalid();
    const terminal = value.kind === "run.completed" || value.kind === "run.failed";
    const state =
      value.kind === "run.completed" || value.kind === "child.finished"
        ? "completed"
        : value.kind === "run.failed" || value.kind === "child.failed"
          ? "failed"
          : "pending";
    if (value.state !== state || (terminal && value.relatedId !== value.origin.submissionId))
      return invalid();
  }
  return value;
};
const quietHours = object({
  timeZone: text(128, 1),
  startMinute: integer(0, 1439),
  endMinute: integer(0, 1439),
});
const policyShape = object({
  revision: id,
  profileId: id,
  triggers: list(sourceKind, 11, true),
  channels: list(channel, 3, true),
  priority,
  quietHours: nullable(quietHours),
  externalDestinationId: nullable(id),
});
const policy: typeof policyShape = (input) => {
  const value = policyShape(input);
  if (value.channels.includes("external") !== (value.externalDestinationId !== null))
    return invalid();
  if (value.quietHours !== null) {
    try {
      // Offset identifiers are not IANA zones, even on runtimes accepting them.
      if (/^[+-]/.test(value.quietHours.timeZone)) return invalid();
      Intl.DateTimeFormat("en", { timeZone: value.quietHours.timeZone });
    } catch {
      return invalid();
    }
  }
  return value;
};
const intentShape = object({
  deliveryId: id,
  source,
  packageInstanceId: id,
  packageGeneration: id,
  policyRevision: id,
  channel: choice("native", "external"),
  destinationRevision: nullable(id),
  priority,
  title: text(128),
  body: text(512),
});
const intent: typeof intentShape = (input) => {
  const value = intentShape(input);
  if ((value.channel === "native") !== (value.destinationRevision === null)) return invalid();
  return value;
};
const resultShape = object({
  instanceId: id,
  deliveryId: id,
  status: choice("submitted", "failed", "unknown", "cancelled"),
  reason: choice(
    "none",
    "unavailable",
    "permission-denied",
    "revoked",
    "disabled",
    "deadline",
    "transport",
    "invalid",
    "cancelled",
  ),
});
const deliveryResult: typeof resultShape = (input) => {
  const value = resultShape(input);
  if (value.status === "submitted" && value.reason !== "none") return invalid();
  return value;
};
const terminalNotice = object({
  deliveryId: id,
  source,
  policyRevision: id,
  priority,
  title: text(128),
  body: text(512),
});
const terminalReceipt = object({
  deliveryId: id,
  attachmentId: id,
  status: choice("accepted", "unavailable"),
});
const deliveryStatus = object({
  deliveryId: id,
  sourceEventId: id,
  channel,
  status: choice("queued", "suppressed", "submitted", "failed", "unknown", "cancelled"),
  reason: choice(
    "none",
    "quiet-hours",
    "duplicate",
    "overflow",
    "unavailable",
    "permission-denied",
    "revoked",
    "disabled",
    "deadline",
    "transport",
    "invalid",
    "cancelled",
  ),
});
const deliverParamsShape = object({ instanceId: id, remainingMs: integer(1, 30000), intent });
const deliverParams: typeof deliverParamsShape = (input) => {
  const value = deliverParamsShape(input);
  if (value.instanceId !== value.intent.packageInstanceId) return invalid();
  return value;
};
const cancelParams = object({
  instanceId: id,
  deliveryId: id,
  reason: choice("user", "revoked", "disabled", "deadline", "disposed"),
});
const cancelResult = object({
  instanceId: id,
  deliveryId: id,
  status: choice("accepted", "already-terminal"),
});
const receiptParamsShape = object({ attachmentId: id, receipt: terminalReceipt });
const receiptParams: typeof receiptParamsShape = (input) => {
  const value = receiptParamsShape(input);
  if (value.attachmentId !== value.receipt.attachmentId) return invalid();
  return value;
};
const receiptResult = object({ status: choice("recorded", "stale") });
const noticeEvent = object({ kind: choice("notification.notice"), notice: terminalNotice });
const statusEvent = object({ kind: choice("notification.status"), status: deliveryStatus });
const event: Check<Value<typeof noticeEvent> | Value<typeof statusEvent>> = (input) => {
  if (
    input !== null &&
    typeof input === "object" &&
    "kind" in input &&
    input.kind === "notification.notice"
  )
    return noticeEvent(input);
  return statusEvent(input);
};
// This is only the extension fragment; the generic48 owner must validate the complete snapshot/envelope.
const snapshotFields = object({
  notificationNotices: list(terminalNotice, 64),
  notificationStatuses: list(deliveryStatus, 128),
});
const payloads = {
  source,
  policy,
  intent,
  result: deliveryResult,
  terminalNotice,
  terminalReceipt,
  deliveryStatus,
  deliverParams,
  cancelParams,
  cancelResult,
  receiptParams,
  receiptResult,
  event,
  snapshotFields,
};
export type NotificationIdentity = Value<typeof identity>;
export type NotificationExecution = Value<typeof execution>;
export type NotificationOrigin = Value<typeof origin>;
export type NotificationKind = Value<typeof sourceKind>;
export type NotificationPriority = Value<typeof priority>;
export type NotificationChannel = Value<typeof channel>;
export type NotificationSource = Value<typeof source>;
export type NotificationPolicy = Value<typeof policy>;
export type NotificationIntent = Value<typeof intent>;
export type NotificationResult = Value<typeof deliveryResult>;
export type NotificationTerminalNotice = Value<typeof terminalNotice>;
export type NotificationTerminalReceipt = Value<typeof terminalReceipt>;
export type NotificationDeliveryStatus = Value<typeof deliveryStatus>;
export type NotificationDeliverParams = Value<typeof deliverParams>;
export type NotificationCancelParams = Value<typeof cancelParams>;
export type NotificationCancelResult = Value<typeof cancelResult>;
export type NotificationReceiptParams = Value<typeof receiptParams>;
export type NotificationReceiptResult = Value<typeof receiptResult>;
export type NotificationEvent = Value<typeof event>;
export type NotificationSnapshotFields = Value<typeof snapshotFields>;
export type NotificationSnapshot = ContributionSnapshot & NotificationSnapshotFields;
export type NotificationPayloadKind = keyof typeof payloads;
export type NotificationPayload<K extends NotificationPayloadKind> = Value<(typeof payloads)[K]>;
export type NotificationLimits = Pick<
  ContributionLimits,
  "frameBytes" | "nesting" | "collectionEntries"
>;
const defaultLimits: NotificationLimits = {
  frameBytes: 65536,
  nesting: 16,
  collectionEntries: 128,
};
function bounded(input: unknown, limits: NotificationLimits): unknown {
  const capturedLimits = captureContributionData(limits);
  const bounds = object({
    frameBytes: integer(1, 65536),
    nesting: integer(0, 16),
    collectionEntries: integer(1, 128),
  })(capturedLimits);
  const value = captureContributionData(input);
  if (value === undefined || Buffer.byteLength(JSON.stringify(value)) > bounds.frameBytes)
    return invalid();
  const visit = (item: unknown, depth: number): void => {
    if (depth > bounds.nesting) return invalid();
    if (Array.isArray(item)) {
      if (item.length > bounds.collectionEntries) return invalid();
      for (const child of item) visit(child, depth + 1);
    } else if (item !== null && typeof item === "object") {
      for (const child of Object.values(item)) visit(child, depth + 1);
    }
  };
  visit(value, 0);
  return value;
}
export function validateNotificationPayload<K extends NotificationPayloadKind>(
  kind: K,
  input: unknown,
  limits: NotificationLimits = defaultLimits,
): NotificationPayload<K> {
  return payloads[kind](bounded(input, limits)) as NotificationPayload<K>;
}
export function isNotificationPayload<K extends NotificationPayloadKind>(
  kind: K,
  input: unknown,
  limits: NotificationLimits = defaultLimits,
): input is NotificationPayload<K> {
  try {
    validateNotificationPayload(kind, input, limits);
    return true;
  } catch {
    return false;
  }
}
export function encodeNotificationPayload<K extends NotificationPayloadKind>(
  kind: K,
  input: NotificationPayload<K>,
  limits: NotificationLimits = defaultLimits,
): string {
  return JSON.stringify(validateNotificationPayload(kind, input, limits));
}
export function decodeNotificationPayload<K extends NotificationPayloadKind>(
  kind: K,
  input: string | Uint8Array,
  limits: NotificationLimits = defaultLimits,
): NotificationPayload<K> {
  if (typeof input === "string" && input !== toUSVString(input)) return invalid();
  if (Buffer.byteLength(input) > Math.min(limits.frameBytes, 65536)) return invalid();
  const bytes = typeof input === "string" ? Buffer.from(input) : input;
  return validateNotificationPayload(
    kind,
    parseControlFrame(Buffer.concat([bytes, Buffer.from("\n")])).value,
    limits,
  );
}

export type NotificationClientFeature = ContributionFeature | "notification.delivery.v1";
export type NotificationClientMode = Omit<ContributionMode, "protocol" | "features"> & {
  readonly protocol: { readonly major: 1; readonly minor: 0 | 1 | 2 };
  readonly features: readonly NotificationClientFeature[];
};
export type NotificationClientHandshake = Omit<
  ContributionHandshake,
  "requiredFeatures" | "optionalFeatures"
> & {
  readonly requiredFeatures: readonly NotificationClientFeature[];
  readonly optionalFeatures: readonly NotificationClientFeature[];
};
export type NotificationClientNegotiation =
  | Exclude<ContributionNegotiation, { status: "selected" }>
  | { readonly status: "selected"; readonly mode: NotificationClientMode };
const clientFeatures: readonly NotificationClientFeature[] = [
  "contribution.registry.v1",
  "contribution.portable.v1",
  "contribution.observers.v1",
  "contribution.hooks.v1",
  "contribution.metadata.v1",
  "contribution.workflow-reviewer.v1",
  "contribution.ui-composition.v1",
  "notification.delivery.v1",
];
const interaction = choice("text", "group", "choice", "input", "button");
const limitsShape = object({
  frameBytes: integer(1024, 65536),
  nesting: integer(4, 16),
  collectionEntries: integer(1, 128),
  queueEvents: integer(1, 32),
});
const protocolVersion = object({ major: integer(0, 65535), minor: integer(0, 65535) });
const feature = choice(...clientFeatures);
const handshakeShape = object({
  protocols: list(protocolVersion, 16),
  requiredFeatures: list(feature, 8, true),
  optionalFeatures: list(feature, 8, true),
  requiredInteractions: list(interaction, 5, true),
  optionalInteractions: list(interaction, 5, true),
  limits: limitsShape,
});
const modeShape = object({
  protocol: protocolVersion,
  features: list(feature, 8, true),
  interactions: list(interaction, 5, true),
  limits: limitsShape,
});
export function negotiateNotificationClient(
  input: unknown,
  available: NotificationClientMode,
  peer: "client" | "plugin",
): NotificationClientNegotiation {
  const rejected = { status: "rejected", reason: "invalid-descriptor" } as const;
  try {
    const offer = handshakeShape(captureContributionData(input));
    const server = modeShape(captureContributionData(available));
    if (
      server.protocol.major !== 1 ||
      ![0, 1, 2].includes(server.protocol.minor) ||
      !offer.protocols.length ||
      new Set(offer.protocols.map((item) => `${item.major}:${item.minor}`)).size !==
        offer.protocols.length ||
      new Set([...offer.requiredFeatures, ...offer.optionalFeatures]).size !==
        offer.requiredFeatures.length + offer.optionalFeatures.length ||
      new Set([...offer.requiredInteractions, ...offer.optionalInteractions]).size !==
        offer.requiredInteractions.length + offer.optionalInteractions.length ||
      (peer === "plugin" &&
        offer.requiredInteractions.length + offer.optionalInteractions.length > 0)
    )
      return rejected;
    const minor = [2, 1, 0].find(
      (candidate) =>
        candidate <= server.protocol.minor &&
        offer.protocols.some((version) => version.major === 1 && version.minor === candidate),
    );
    if (minor === undefined) return { status: "rejected", reason: "unsupported-version" };
    if (minor < 2) {
      const oldAvailable: ContributionMode = {
        ...server,
        protocol: { major: 1, minor: minor as 0 | 1 },
        features: server.features.filter(
          (item): item is ContributionFeature => item !== "notification.delivery.v1",
        ),
      };
      // Delegate closed old schemas, including their refusal classification, unchanged.
      return negotiateContributions(offer, oldAvailable, peer);
    }
    const limits: ContributionLimits = {
      frameBytes: Math.min(offer.limits.frameBytes, server.limits.frameBytes),
      nesting: Math.min(offer.limits.nesting, server.limits.nesting),
      collectionEntries: Math.min(offer.limits.collectionEntries, server.limits.collectionEntries),
      queueEvents: Math.min(offer.limits.queueEvents, server.limits.queueEvents),
    };
    const bound = {
      frameBytes: limits.frameBytes,
      nesting: limits.nesting,
      collectionEntries: limits.collectionEntries,
    };
    bounded(offer, bound);
    if (offer.requiredFeatures.some((item) => !server.features.includes(item)))
      return { status: "rejected", reason: "unsupported-required-feature" };
    if (offer.requiredInteractions.some((item) => !server.interactions.includes(item)))
      return { status: "rejected", reason: "unsupported-required-interaction" };
    const selected = clientFeatures.filter(
      (item) =>
        server.features.includes(item) &&
        [...offer.requiredFeatures, ...offer.optionalFeatures].includes(item),
    );
    for (const item of selected.slice()) {
      if (
        (item !== "contribution.registry.v1" && !selected.includes("contribution.registry.v1")) ||
        (item === "contribution.ui-composition.v1" &&
          !selected.includes("contribution.portable.v1"))
      ) {
        if (offer.requiredFeatures.includes(item))
          return { status: "rejected", reason: "unsupported-required-feature" };
        selected.splice(selected.indexOf(item), 1);
      }
    }
    const mode: NotificationClientMode = {
      protocol: { major: 1, minor: 2 },
      features: selected,
      interactions: server.interactions.filter((item: ContributionInteraction) =>
        (
          [...offer.requiredInteractions, ...offer.optionalInteractions] as readonly string[]
        ).includes(item),
      ),
      limits,
    };
    bounded(mode, bound);
    return { status: "selected", mode };
  } catch {
    return rejected;
  }
}

export function supportsNotificationClient(mode: NotificationClientMode): boolean {
  try {
    const value = modeShape(captureContributionData(mode));
    return (
      value.protocol.major === 1 &&
      value.protocol.minor === 2 &&
      value.features.includes("notification.delivery.v1") &&
      value.features.includes("contribution.registry.v1")
    );
  } catch {
    return false;
  }
}
export function validateNotificationClientPayload<
  K extends "event" | "snapshotFields" | "receiptParams" | "receiptResult",
>(kind: K, input: unknown, mode: NotificationClientMode): NotificationPayload<K> {
  const captured = modeShape(captureContributionData(mode));
  if (
    captured.protocol.major !== 1 ||
    captured.protocol.minor !== 2 ||
    !captured.features.includes("notification.delivery.v1") ||
    !captured.features.includes("contribution.registry.v1")
  )
    return invalid();
  return validateNotificationPayload(kind, input, {
    frameBytes: captured.limits.frameBytes,
    nesting: captured.limits.nesting,
    collectionEntries: captured.limits.collectionEntries,
  });
}

export type NotificationHostFeature =
  | "host.supervision.v1"
  | "host.observation.v1"
  | "notification.delivery.v1";
export interface NotificationHostMode {
  readonly protocol: { readonly major: 1; readonly minor: 0 | 1 | 2 };
  readonly features: readonly NotificationHostFeature[];
}
export function supportsNotificationHost(mode: NotificationHostMode): boolean {
  const shape = object({
    protocol: protocolVersion,
    features: list(
      choice("host.supervision.v1", "host.observation.v1", "notification.delivery.v1"),
      3,
      true,
    ),
  });
  try {
    const value = shape(captureContributionData(mode));
    return (
      value.protocol.major === 1 &&
      value.protocol.minor === 2 &&
      value.features.includes("host.supervision.v1") &&
      value.features.includes("notification.delivery.v1")
    );
  } catch {
    return false;
  }
}

export function validateNotificationHostPayload<
  K extends "deliverParams" | "result" | "cancelParams" | "cancelResult",
>(
  kind: K,
  input: unknown,
  mode: NotificationHostMode,
  limits: NotificationLimits = defaultLimits,
): NotificationPayload<K> {
  if (!supportsNotificationHost(mode)) return invalid();
  return validateNotificationPayload(kind, input, limits);
}

export function validateNotificationDeliveryResult(
  input: unknown,
  params: NotificationDeliverParams,
  limits: NotificationLimits = defaultLimits,
): NotificationResult {
  const request = validateNotificationPayload("deliverParams", params, limits);
  const response = validateNotificationPayload("result", input, limits);
  if (
    request.instanceId !== response.instanceId ||
    request.intent.deliveryId !== response.deliveryId
  )
    return invalid();
  return response;
}

function inheritedSnapshotMode(mode: NotificationClientMode): ContributionMode {
  const value = modeShape(captureContributionData(mode));
  if (!supportsNotificationClient(mode)) return invalid();
  const inherited: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: value.features.filter(
      (item): item is ContributionFeature => item !== "notification.delivery.v1",
    ),
    interactions: value.interactions,
    limits: value.limits,
  };
  const selected = negotiateContributions(
    {
      protocols: [inherited.protocol],
      requiredFeatures: inherited.features,
      optionalFeatures: [],
      requiredInteractions: inherited.interactions,
      optionalInteractions: [],
      limits: inherited.limits,
    },
    inherited,
    "client",
  );
  if (selected.status !== "selected") return invalid();
  return selected.mode;
}

// Fits a complete containing value, not a transport schema, authenticated channel or stream state.
export function fitsNotificationEnvelope(input: unknown, mode: NotificationClientMode): boolean {
  try {
    const inherited = inheritedSnapshotMode(mode);
    const value = captureContributionData(input);
    return (
      value !== undefined &&
      fitsContributionEnvelope(value, inherited) &&
      Buffer.byteLength(JSON.stringify(value)) + 1 <= inherited.limits.frameBytes
    );
  } catch {
    return false;
  }
}

export function validateNotificationSnapshot(
  input: unknown,
  mode: NotificationClientMode,
): NotificationSnapshot {
  const inherited = inheritedSnapshotMode(mode);
  const value = bounded(input, {
    frameBytes: inherited.limits.frameBytes,
    nesting: inherited.limits.nesting,
    collectionEntries: inherited.limits.collectionEntries,
  });
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  const fields = value as Record<string, unknown>;
  const names = [
    "identity",
    "cursor",
    "registryRevision",
    "configRevision",
    "records",
    "deliveries",
    "notificationNotices",
    "notificationStatuses",
  ];
  if (
    Object.keys(fields).length !== names.length ||
    names.some((name) => !Object.hasOwn(fields, name))
  )
    return invalid();
  const base = captureContributionSnapshotBase(
    {
      identity: fields["identity"],
      cursor: fields["cursor"],
      registryRevision: fields["registryRevision"],
      configRevision: fields["configRevision"],
      records: fields["records"],
      deliveries: fields["deliveries"],
    },
    inherited,
  );
  if (base === undefined) return invalid();
  const extension = snapshotFields({
    notificationNotices: fields["notificationNotices"],
    notificationStatuses: fields["notificationStatuses"],
  });
  if (
    new Set(extension.notificationNotices.map((item) => item.deliveryId)).size !==
      extension.notificationNotices.length ||
    new Set(extension.notificationStatuses.map((item) => item.deliveryId)).size !==
      extension.notificationStatuses.length ||
    extension.notificationNotices.some(
      (item) =>
        item.source.identity.runtimeId !== base.identity.runtimeId ||
        item.source.identity.historyId !== base.identity.historyId ||
        item.source.identity.sessionId !== base.identity.sessionId,
    )
  )
    return invalid();
  const result: NotificationSnapshot = { ...base, ...extension };
  if (!fitsNotificationEnvelope(result, mode)) return invalid();
  return result;
}

export function isNotificationSnapshot(
  input: unknown,
  mode: NotificationClientMode,
): input is NotificationSnapshot {
  try {
    validateNotificationSnapshot(input, mode);
    return true;
  } catch {
    return false;
  }
}

// LF-delimited snapshot VALUE codecs; the generic owner still validates the enclosing wire message.
export function encodeNotificationSnapshot(
  input: NotificationSnapshot,
  mode: NotificationClientMode,
): Uint8Array {
  return Buffer.from(`${JSON.stringify(validateNotificationSnapshot(input, mode))}\n`);
}

export function decodeNotificationSnapshot(
  frame: Uint8Array,
  mode: NotificationClientMode,
): NotificationSnapshot {
  const inherited = inheritedSnapshotMode(mode);
  if (frame.byteLength > inherited.limits.frameBytes) return invalid();
  return validateNotificationSnapshot(parseControlFrame(frame).value, mode);
}

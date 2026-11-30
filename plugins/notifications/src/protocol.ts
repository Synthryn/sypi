import { toUSVString } from "node:util";
import { captureContributionData, type ContributionLimits } from "sypi/sdk/contributions";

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
const payloads = { source, policy, intent, result: deliveryResult };
export type NotificationIdentity = Value<typeof identity>;
export type NotificationKind = Value<typeof sourceKind>;
export type NotificationChannel = Value<typeof channel>;
export type NotificationSource = Value<typeof source>;
export type NotificationPolicy = Value<typeof policy>;
export type NotificationIntent = Value<typeof intent>;
export type NotificationResult = Value<typeof deliveryResult>;
export type NotificationDeliveryStatus = Value<typeof deliveryStatus>;
type NotificationPayloadKind = keyof typeof payloads;
type NotificationPayload<K extends NotificationPayloadKind> = Value<(typeof payloads)[K]>;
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

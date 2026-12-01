import { types as runtimeTypes } from "node:util";
import {
  type PluginHostId,
  type PluginHostRevision,
  type PluginHostVersion,
  type PluginHostProtocol,
  type PluginHostPackage,
  type PluginHostScope,
  type PluginHostHandler,
  type PluginHostInstance,
  type PluginHostLimits,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostGrants,
  type PluginHostJson,
} from "./plugin-host-contract.ts";

export type ObjectValue = Record<string, unknown>;
export type Guard = (value: unknown) => boolean;
export const encoder = new TextEncoder();
export function text(value: unknown, maximum: number, minimum = 0): value is string {
  if (
    typeof value !== "string" ||
    encoder.encode(value).length > maximum ||
    encoder.encode(value).length < minimum
  )
    return false;
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}
export function object(value: unknown): value is ObjectValue {
  if (
    value === null ||
    typeof value !== "object" ||
    runtimeTypes.isProxy(value) ||
    Array.isArray(value) ||
    Object.hasOwn(Object.prototype, "toJSON")
  )
    return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === null || prototype === Object.prototype) &&
    Reflect.ownKeys(value).every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return (
        typeof key === "string" && descriptor?.enumerable && Object.hasOwn(descriptor, "value")
      );
    })
  );
}
export function shape(
  value: unknown,
  required: Record<string, Guard>,
  optional: Record<string, Guard> = {},
): value is ObjectValue {
  return (
    object(value) &&
    Object.keys(value).every(
      (key) => Object.hasOwn(required, key) || Object.hasOwn(optional, key),
    ) &&
    Object.entries(required).every(
      ([key, guard]) => Object.hasOwn(value, key) && guard(value[key]),
    ) &&
    Object.entries(optional).every(
      ([key, guard]) => !Object.hasOwn(value, key) || guard(value[key]),
    )
  );
}
export const integer =
  (minimum: number, maximum: number): Guard =>
  (value) =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum;
export const oneOf =
  (...values: readonly unknown[]): Guard =>
  (value) =>
    values.includes(value);
export function list(
  value: unknown,
  guard: Guard,
  maximum: number,
  unique = false,
): value is readonly unknown[] {
  if (
    !Array.isArray(value) ||
    runtimeTypes.isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Object.hasOwn(Array.prototype, "toJSON") ||
    Object.hasOwn(Object.prototype, "toJSON") ||
    value.length > maximum
  )
    return false;
  if (Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, "value") || !guard(descriptor.value))
      return false;
  }
  return (
    !unique ||
    new Set(
      value.map((item) =>
        object(item) ? JSON.stringify(item, Object.keys(item).toSorted()) : JSON.stringify(item),
      ),
    ).size === value.length
  );
}
export function isPluginHostId(value: unknown): value is PluginHostId {
  return text(value, 256, 1);
}
export function isPluginHostRevision(value: unknown): value is PluginHostRevision {
  return isPluginHostId(value);
}
export const version = (value: unknown): value is PluginHostVersion =>
  shape(value, { major: integer(0, 65535), minor: integer(0, 65535), patch: integer(0, 65535) });
export const protocol = (value: unknown): value is PluginHostProtocol =>
  shape(value, { major: integer(0, 65535), minor: integer(0, 65535) });
export function isPluginHostPackage(value: unknown): value is PluginHostPackage {
  return shape(value, {
    origin: isPluginHostId,
    id: isPluginHostId,
    version,
    digest: isPluginHostRevision,
  });
}
export const scopeKeys = [
  "runtimeId",
  "historyId",
  "sessionId",
  "profileId",
  "runId",
  "operationId",
  "generation",
  "configRevision",
] as const;
export function isPluginHostScope(value: unknown): value is PluginHostScope {
  return shape(value, Object.fromEntries(scopeKeys.map((key) => [key, isPluginHostId])));
}
export function isPluginHostHandler(value: unknown): value is PluginHostHandler {
  return shape(value, {
    id: isPluginHostId,
    inputContract: isPluginHostRevision,
    outputContract: isPluginHostRevision,
  });
}
export function isPluginHostInstance(value: unknown): value is PluginHostInstance {
  return shape(value, {
    runtimeId: isPluginHostId,
    instanceId: isPluginHostId,
    profileId: isPluginHostId,
    generation: isPluginHostId,
    configRevision: isPluginHostRevision,
    stateNamespace: isPluginHostId,
    package: isPluginHostPackage,
  });
}
export function isPluginHostLimits(value: unknown): value is PluginHostLimits {
  return shape(value, {
    frameBytes: integer(1024, 65536),
    nesting: integer(4, 16),
    identifierBytes: integer(3, 256),
    collectionEntries: integer(1, 128),
  });
}
const action = oneOf(
  "operation.read",
  "operation.state.write",
  "contribution.describe",
  "handler.invoke",
  "workspace.read-or-replace",
  "command.execute",
  "operation.cancel-own",
);
export function isPluginHostGrants(value: unknown): value is PluginHostGrants {
  return shape(value, {
    revision: isPluginHostRevision,
    actions: (items) => list(items, action, 8, true),
  });
}
export const feature = oneOf(
  "host.supervision.v1",
  "host.effects.v1",
  "host.observation.v1",
  "host.contributions.v1",
  "host.child-work.v1",
  "host.configuration.v1",
);
export const features: Guard = (value) => list(value, feature, 6, true);
export const label: Guard = (value) => text(value, 1024);
export const effects = oneOf("none", "known", "unknown");
const errorKind = oneOf(
  "unsupported-version",
  "unsupported-required-feature",
  "not-ready",
  "not-authorized",
  "stale-instance",
  "stale-scope",
  "stale-contract",
  "unknown-handler",
  "limit-exceeded",
  "cancelled",
  "deadline-exceeded",
  "unavailable",
  "protocol-state",
  "revision-conflict",
  "undeclared-contribution",
  "reentry",
  "occurrence-conflict",
  "already-terminal",
);
export const error: Guard = (value) =>
  shape(
    value,
    { code: integer(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), message: label },
    { data: (data) => shape(data, { kind: errorKind }) },
  );
export function json(
  value: unknown,
  limits: PluginHostLimits,
  depth: number,
  stringBytes = 16384,
): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return text(value, stringBytes);
  if (typeof value === "number") return Number.isSafeInteger(value);
  if (depth > limits.nesting) return false;
  if (Array.isArray(value))
    return list(
      value,
      (item) => json(item, limits, depth + 1, stringBytes),
      limits.collectionEntries,
    );
  return (
    object(value) &&
    Object.keys(value).length <= limits.collectionEntries &&
    Object.entries(value).every(
      ([key, item]) =>
        text(key, limits.identifierBytes) && json(item, limits, depth + 1, stringBytes),
    )
  );
}
export function isPluginHostJson(
  value: unknown,
  limits: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS,
): value is PluginHostJson {
  return json(value, limits, 1);
}
export const occurrence = { instanceId: isPluginHostId, occurrenceId: isPluginHostId };
export const actionReference = { ...occurrence, actionId: isPluginHostId };
export const nullableId: Guard = (value) => value === null || isPluginHostId(value);
export const hostJson: Guard = (value) => json(value, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1);
/**
 * An effect's result may carry a response body up to a frame's size (a network GET, at most 48 KiB):
 * strings are bounded only by the frame, not by the 16 KiB every other host value keeps.
 */
export const effectResultJson: Guard = (value) =>
  json(value, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1, PLUGIN_HOST_BOOTSTRAP_LIMITS.frameBytes);
export const sequence: Guard = (value) => text(value, 128, 1) && /^(0|[1-9][0-9]*)$/u.test(value);
export const actionValue: Guard = (value) =>
  shape(value, { kind: oneOf("press") }) ||
  shape(value, { kind: oneOf("choice"), optionId: isPluginHostId }) ||
  shape(value, { kind: oneOf("input"), text: (item) => text(item, 65536) });

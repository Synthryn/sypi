import { types as runtimeTypes } from "node:util";
import { parseControlFrame } from "./session-contract.ts";

// These shape checks establish no authority, registration, or executable readiness.
export type PluginHostId = string;
export type PluginHostRevision = PluginHostId;
export interface PluginHostVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}
export interface PluginHostProtocol {
  readonly major: number;
  readonly minor: number;
}
export interface PluginHostPackage {
  readonly origin: PluginHostId;
  readonly id: PluginHostId;
  readonly version: PluginHostVersion;
  readonly digest: PluginHostRevision;
}
export interface PluginHostScope {
  readonly runtimeId: PluginHostId;
  readonly historyId: PluginHostId;
  readonly sessionId: PluginHostId;
  readonly profileId: PluginHostId;
  readonly runId: PluginHostId;
  readonly operationId: PluginHostId;
  readonly generation: PluginHostId;
  readonly configRevision: PluginHostRevision;
}
export interface PluginHostHandler {
  readonly id: PluginHostId;
  readonly inputContract: PluginHostRevision;
  readonly outputContract: PluginHostRevision;
}
export interface PluginHostInstance {
  readonly runtimeId: PluginHostId;
  readonly instanceId: PluginHostId;
  readonly profileId: PluginHostId;
  readonly generation: PluginHostId;
  readonly configRevision: PluginHostRevision;
  readonly stateNamespace: PluginHostId;
  readonly package: PluginHostPackage;
}
export interface PluginHostLimits {
  readonly frameBytes: number;
  readonly nesting: number;
  readonly identifierBytes: number;
  readonly collectionEntries: number;
}
export const PLUGIN_HOST_BOOTSTRAP_LIMITS: PluginHostLimits = Object.freeze({
  frameBytes: 65_536,
  nesting: 16,
  identifierBytes: 256,
  collectionEntries: 128,
});
export type PluginHostAction =
  | "operation.read"
  | "operation.state.write"
  | "contribution.describe"
  | "handler.invoke"
  | "workspace.read-or-replace"
  | "command.execute"
  | "operation.cancel-own";
export interface PluginHostGrants {
  readonly revision: PluginHostRevision;
  readonly actions: readonly PluginHostAction[];
}
export type PluginHostFeature = "host.supervision.v1";
export type PluginHostJson =
  | null
  | boolean
  | string
  | number
  | readonly PluginHostJson[]
  | { readonly [key: string]: PluginHostJson };
export type PluginHostErrorKind =
  | "unsupported-version"
  | "unsupported-required-feature"
  | "not-ready"
  | "not-authorized"
  | "stale-instance"
  | "stale-scope"
  | "stale-contract"
  | "unknown-handler"
  | "limit-exceeded"
  | "cancelled"
  | "deadline-exceeded"
  | "unavailable"
  | "protocol-state"
  | "already-terminal";
export interface PluginHostError {
  readonly code: number;
  readonly message: string;
  readonly data?: { readonly kind: PluginHostErrorKind };
}
export interface PluginHostMethodMap {
  "host.handshake": {
    params: {
      readonly protocols: readonly PluginHostProtocol[];
      readonly applicationVersion: PluginHostVersion;
      readonly package: PluginHostPackage;
      readonly requiredFeatures: readonly PluginHostFeature[];
      readonly optionalFeatures: readonly PluginHostFeature[];
      readonly limits: PluginHostLimits;
    };
    result: {
      readonly protocol: PluginHostProtocol;
      readonly hostVersion: PluginHostVersion;
      readonly instance: PluginHostInstance;
      readonly features: readonly PluginHostFeature[];
      readonly limits: PluginHostLimits;
      readonly grants: PluginHostGrants;
    };
  };
  "host.ready": {
    params:
      | { readonly instanceId: PluginHostId; readonly status: "ready" }
      | { readonly instanceId: PluginHostId; readonly status: "failed"; readonly reason: string };
    result: { readonly instanceId: PluginHostId; readonly status: "validated" | "rejected" };
  };
  "plugin.invoke": {
    params: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly scope: PluginHostScope;
      readonly handler: PluginHostHandler;
      readonly remainingMs: number;
      readonly input: PluginHostJson;
    };
    result:
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "completed";
          readonly output: PluginHostJson;
        }
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "cancelled";
          readonly effects: "none" | "known" | "unknown";
        }
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "failed";
          readonly effects: "none" | "known" | "unknown";
          readonly reason: string;
        };
  };
  "plugin.cancel": {
    params: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly scope: PluginHostScope;
      readonly reason: "user" | "revoked" | "disabled" | "deadline";
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly status: "accepted" | "already-terminal";
    };
  };
  "plugin.ping": {
    params: { readonly instanceId: PluginHostId; readonly nonce: PluginHostId };
    result: {
      readonly instanceId: PluginHostId;
      readonly nonce: PluginHostId;
      readonly status: "alive";
    };
  };
  "plugin.shutdown": {
    params: {
      readonly instanceId: PluginHostId;
      readonly reason: "drained" | "failed" | "revoked";
    };
    result: { readonly instanceId: PluginHostId; readonly status: "accepted" };
  };
}
export type PluginHostMethod = keyof PluginHostMethodMap;
export type PluginHostRequest = {
  [M in PluginHostMethod]: {
    readonly jsonrpc: "2.0";
    readonly id: PluginHostId;
    readonly method: M;
    readonly params: PluginHostMethodMap[M]["params"];
  };
}[PluginHostMethod];
export type PluginHostSuccess<M extends PluginHostMethod = PluginHostMethod> = {
  readonly jsonrpc: "2.0";
  readonly id: PluginHostId;
  readonly result: PluginHostMethodMap[M]["result"];
};
export interface PluginHostFailure {
  readonly jsonrpc: "2.0";
  readonly id: PluginHostId | null;
  readonly error: PluginHostError;
}
export type PluginHostNotification =
  | {
      readonly jsonrpc: "2.0";
      readonly method: "plugin.diagnostic";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly severity: "debug" | "info" | "warning" | "error";
        readonly code: PluginHostId;
        readonly message: string;
        readonly invocationId?: PluginHostId;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "host.authority.changed";
      readonly params: { readonly instanceId: PluginHostId; readonly grants: PluginHostGrants };
    };
export type PluginHostEnvelope =
  | PluginHostRequest
  | PluginHostSuccess
  | PluginHostFailure
  | PluginHostNotification;

type ObjectValue = Record<string, unknown>;
type Guard = (value: unknown) => boolean;
const encoder = new TextEncoder();
function text(value: unknown, maximum: number, minimum = 0): value is string {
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
function object(value: unknown): value is ObjectValue {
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
function shape(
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
const integer =
  (minimum: number, maximum: number): Guard =>
  (value) =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum;
const oneOf =
  (...values: readonly unknown[]): Guard =>
  (value) =>
    values.includes(value);
function list(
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
const version = (value: unknown): value is PluginHostVersion =>
  shape(value, { major: integer(0, 65535), minor: integer(0, 65535), patch: integer(0, 65535) });
const protocol = (value: unknown): value is PluginHostProtocol =>
  shape(value, { major: integer(0, 65535), minor: integer(0, 65535) });
export function isPluginHostPackage(value: unknown): value is PluginHostPackage {
  return shape(value, {
    origin: isPluginHostId,
    id: isPluginHostId,
    version,
    digest: isPluginHostRevision,
  });
}
const scopeKeys = [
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
const feature = oneOf("host.supervision.v1");
const features: Guard = (value) => list(value, feature, 1, true);
const label: Guard = (value) => text(value, 1024);
const effects = oneOf("none", "known", "unknown");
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
  "already-terminal",
);
const error: Guard = (value) =>
  shape(
    value,
    { code: integer(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), message: label },
    { data: (data) => shape(data, { kind: errorKind }) },
  );
function json(value: unknown, limits: PluginHostLimits, depth: number): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return text(value, 16384);
  if (typeof value === "number") return Number.isSafeInteger(value);
  if (depth > limits.nesting) return false;
  if (Array.isArray(value))
    return list(value, (item) => json(item, limits, depth + 1), limits.collectionEntries);
  return (
    object(value) &&
    Object.keys(value).length <= limits.collectionEntries &&
    Object.entries(value).every(
      ([key, item]) => text(key, limits.identifierBytes) && json(item, limits, depth + 1),
    )
  );
}
const params: Record<PluginHostMethod, Guard> = {
  "host.handshake": (value) =>
    shape(value, {
      protocols: (items) => list(items, protocol, 16, true),
      applicationVersion: version,
      package: isPluginHostPackage,
      requiredFeatures: features,
      optionalFeatures: features,
      limits: isPluginHostLimits,
    }),
  "host.ready": (value) =>
    shape(value, { instanceId: isPluginHostId, status: oneOf("ready") }) ||
    shape(value, { instanceId: isPluginHostId, status: oneOf("failed"), reason: label }),
  "plugin.invoke": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      scope: isPluginHostScope,
      handler: isPluginHostHandler,
      remainingMs: integer(1, 120000),
      input: (input) => json(input, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1),
    }),
  "plugin.cancel": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      scope: isPluginHostScope,
      reason: oneOf("user", "revoked", "disabled", "deadline"),
    }),
  "plugin.ping": (value) => shape(value, { instanceId: isPluginHostId, nonce: isPluginHostId }),
  "plugin.shutdown": (value) =>
    shape(value, { instanceId: isPluginHostId, reason: oneOf("drained", "failed", "revoked") }),
};
const results: Record<PluginHostMethod, Guard> = {
  "host.handshake": (value) =>
    shape(value, {
      protocol,
      hostVersion: version,
      instance: isPluginHostInstance,
      features,
      limits: isPluginHostLimits,
      grants: isPluginHostGrants,
    }),
  "host.ready": (value) =>
    shape(value, { instanceId: isPluginHostId, status: oneOf("validated", "rejected") }),
  "plugin.invoke": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("completed"),
      output: (output) => json(output, PLUGIN_HOST_BOOTSTRAP_LIMITS, 1),
    }) ||
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("cancelled"),
      effects,
    }) ||
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("failed"),
      effects,
      reason: label,
    }),
  "plugin.cancel": (value) =>
    shape(value, {
      instanceId: isPluginHostId,
      invocationId: isPluginHostId,
      status: oneOf("accepted", "already-terminal"),
    }),
  "plugin.ping": (value) =>
    shape(value, { instanceId: isPluginHostId, nonce: isPluginHostId, status: oneOf("alive") }),
  "plugin.shutdown": (value) =>
    shape(value, { instanceId: isPluginHostId, status: oneOf("accepted") }),
};
const notifications: Record<PluginHostNotification["method"], Guard> = {
  "plugin.diagnostic": (value) =>
    shape(
      value,
      {
        instanceId: isPluginHostId,
        severity: oneOf("debug", "info", "warning", "error"),
        code: isPluginHostId,
        message: label,
      },
      { invocationId: isPluginHostId },
    ),
  "host.authority.changed": (value) =>
    shape(value, { instanceId: isPluginHostId, grants: isPluginHostGrants }),
};
const idFields = new Set([
  "id",
  "origin",
  "digest",
  ...scopeKeys,
  "instanceId",
  "stateNamespace",
  "revision",
  "inputContract",
  "outputContract",
  "invocationId",
  "nonce",
  "code",
]);
function selectedBounds(value: unknown, limits: PluginHostLimits, depth = 1, field = ""): boolean {
  if (typeof value === "string")
    return !idFields.has(field) || text(value, limits.identifierBytes, 1);
  if (value === null || typeof value !== "object") return true;
  if (depth > limits.nesting) return false;
  if (field === "input" || field === "output") return json(value, limits, depth);
  if (Array.isArray(value))
    return list(value, (item) => selectedBounds(item, limits, depth + 1), limits.collectionEntries);
  return (
    object(value) &&
    Object.entries(value).every(([key, item]) => selectedBounds(item, limits, depth + 1, key))
  );
}
function invalid(): never {
  throw new TypeError("invalid plugin host frame");
}
export type PluginHostDecodeContext = {
  readonly direction: "plugin-to-host" | "host-to-plugin";
  readonly responseMethod?: PluginHostMethod;
  readonly limits?: PluginHostLimits;
};
function validate(value: unknown, context: PluginHostDecodeContext): PluginHostEnvelope {
  const limits = context.limits ?? PLUGIN_HOST_BOOTSTRAP_LIMITS;
  if (
    !isPluginHostLimits(limits) ||
    !object(value) ||
    value["jsonrpc"] !== "2.0" ||
    !selectedBounds(value, limits)
  )
    return invalid();
  const peerRequest = context.direction === "plugin-to-host" ? "p:" : "h:";
  const peerResponse = context.direction === "plugin-to-host" ? "h:" : "p:";
  const requestId: Guard = (id) =>
    isPluginHostId(id) && id.startsWith(peerRequest) && id.length > 2;
  const responseId: Guard = (id) =>
    isPluginHostId(id) && id.startsWith(peerResponse) && id.length > 2;
  if (Object.hasOwn(value, "method")) {
    const method = value["method"];
    if (typeof method !== "string") return invalid();
    if (Object.hasOwn(value, "id")) {
      const allowed =
        context.direction === "plugin-to-host"
          ? ["host.handshake", "host.ready"]
          : ["plugin.invoke", "plugin.cancel", "plugin.ping", "plugin.shutdown"];
      if (
        !allowed.includes(method) ||
        !Object.hasOwn(params, method) ||
        !shape(value, {
          jsonrpc: oneOf("2.0"),
          id: requestId,
          method: oneOf(method),
          params: params[method as PluginHostMethod],
        })
      )
        return invalid();
    } else {
      const allowed =
        context.direction === "plugin-to-host" ? "plugin.diagnostic" : "host.authority.changed";
      if (
        method !== allowed ||
        !shape(value, {
          jsonrpc: oneOf("2.0"),
          method: oneOf(method),
          params: notifications[allowed],
        })
      )
        return invalid();
    }
  } else if (Object.hasOwn(value, "error")) {
    if (!shape(value, { jsonrpc: oneOf("2.0"), id: (id) => id === null || responseId(id), error }))
      return invalid();
  } else {
    if (
      !context.responseMethod ||
      !shape(value, {
        jsonrpc: oneOf("2.0"),
        id: responseId,
        result: results[context.responseMethod],
      })
    )
      return invalid();
  }
  return value as unknown as PluginHostEnvelope;
}
export function decodePluginHostFrame(
  frame: Uint8Array,
  context: PluginHostDecodeContext,
): PluginHostEnvelope {
  const limits = context.limits ?? PLUGIN_HOST_BOOTSTRAP_LIMITS;
  if (frame.length > limits.frameBytes) return invalid();
  let quoted = false;
  let escaped = false;
  let depth = 0;
  for (const byte of frame) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (byte === 92) escaped = true;
      else if (byte === 34) quoted = false;
    } else if (byte === 34) quoted = true;
    else if (byte === 123 || byte === 91) {
      if (++depth > limits.nesting) return invalid();
    } else if (byte === 125 || byte === 93) depth--;
  }
  return validate(parseControlFrame(frame).value, context);
}
export function encodePluginHostFrame(
  value: PluginHostEnvelope,
  context: PluginHostDecodeContext,
): Uint8Array {
  validate(value, context);
  const frame = encoder.encode(`${JSON.stringify(value)}\n`);
  decodePluginHostFrame(frame, context);
  return frame;
}

/** Retains at most one bounded partial frame; any invalid line permanently closes this decoder. */
export class PluginHostFramer {
  private pending: number[] = [];
  private closed = false;
  push(bytes: Uint8Array, context: PluginHostDecodeContext): readonly PluginHostEnvelope[] {
    if (this.closed) return invalid();
    const frames: PluginHostEnvelope[] = [];
    try {
      for (const byte of bytes) {
        if (this.pending.length >= (context.limits ?? PLUGIN_HOST_BOOTSTRAP_LIMITS).frameBytes)
          return invalid();
        this.pending.push(byte);
        if (byte === 10) {
          frames.push(decodePluginHostFrame(Uint8Array.from(this.pending), context));
          this.pending = [];
        }
      }
      return frames;
    } catch (cause) {
      this.closed = true;
      this.pending = [];
      throw cause;
    }
  }
  finish(): void {
    this.closed = true;
    if (this.pending.length !== 0) {
      this.pending = [];
      invalid();
    }
  }
}

/** Preflights the exact success before publishing a selected policy; no identity is shortened. */
export function negotiatePluginHost(
  request: Extract<PluginHostRequest, { method: "host.handshake" }>,
  instance: PluginHostInstance,
  hostVersion: PluginHostVersion,
  grants: PluginHostGrants,
  policy: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS,
): PluginHostSuccess<"host.handshake"> | PluginHostFailure {
  encodePluginHostFrame(request, { direction: "plugin-to-host" });
  if (
    !isPluginHostInstance(instance) ||
    !version(hostVersion) ||
    !isPluginHostGrants(grants) ||
    !isPluginHostLimits(policy)
  )
    return invalid();
  const refuse = (kind: PluginHostErrorKind): PluginHostFailure => ({
    jsonrpc: "2.0",
    id: request.id,
    error: { code: -32000, message: "Plugin host negotiation refused", data: { kind } },
  });
  const offered = request.params.package;
  if (
    offered.id !== instance.package.id ||
    offered.origin !== instance.package.origin ||
    offered.digest !== instance.package.digest ||
    offered.version.major !== instance.package.version.major ||
    offered.version.minor !== instance.package.version.minor ||
    offered.version.patch !== instance.package.version.patch
  )
    return refuse("stale-instance");
  if (!request.params.protocols.some((item) => item.major === 1 && item.minor === 0))
    return refuse("unsupported-version");
  if (request.params.requiredFeatures.some((item) => item !== "host.supervision.v1"))
    return refuse("unsupported-required-feature");
  const limits: PluginHostLimits = {
    frameBytes: Math.min(policy.frameBytes, request.params.limits.frameBytes),
    nesting: Math.min(policy.nesting, request.params.limits.nesting),
    identifierBytes: Math.min(policy.identifierBytes, request.params.limits.identifierBytes),
    collectionEntries: Math.min(policy.collectionEntries, request.params.limits.collectionEntries),
  };
  const selected: PluginHostSuccess<"host.handshake"> = {
    jsonrpc: "2.0",
    id: request.id,
    result: {
      protocol: { major: 1, minor: 0 },
      hostVersion,
      instance,
      features:
        request.params.requiredFeatures.length || request.params.optionalFeatures.length
          ? ["host.supervision.v1"]
          : [],
      limits,
      grants,
    },
  };
  try {
    encodePluginHostFrame(selected, {
      direction: "host-to-plugin",
      responseMethod: "host.handshake",
      limits,
    });
  } catch {
    return refuse("limit-exceeded");
  }
  return selected;
}

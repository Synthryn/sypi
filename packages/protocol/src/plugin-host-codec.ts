import { isChildWorkEffect } from "./child-work-contract.ts";
import { parseControlFrame } from "./session-contract.ts";
import { fitsContributionEnvelope } from "./plugin-contribution-validation.ts";
import {
  type PluginHostVersion,
  type PluginHostInstance,
  type PluginHostLimits,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostGrants,
  type PluginHostFeature,
  type PluginHostErrorKind,
  type PluginHostRequest,
  type PluginHostSuccess,
  type PluginHostFailure,
  type PluginHostEnvelope,
  type PluginHostDecodeContext,
} from "./plugin-host-contract.ts";
import {
  type Guard,
  encoder,
  text,
  object,
  shape,
  oneOf,
  list,
  isPluginHostId,
  version,
  scopeKeys,
  isPluginHostInstance,
  isPluginHostLimits,
  isPluginHostGrants,
  feature,
  error,
  json,
} from "./plugin-host-guards.ts";
import { routeParams, routeResults, routeFeature, params, results } from "./plugin-host-routes.ts";
import {
  CHANNEL_DATA_BYTES,
  CHANNEL_TEXT_BYTES,
  notifications,
} from "./plugin-host-notifications.ts";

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
  "occurrenceId",
  "actionId",
  "actionRevision",
  "registrationId",
  "expectedRevision",
  "subscriptionId",
  "streamId",
  "observationId",
  "eventId",
  "relatedId",
  "profileId",
  "configRevision",
  "submissionId",
  "viewId",
  "viewRevision",
  "nodeId",
  "destinationId",
  "destinationRevision",
  "key",
  "packageDigest",
  "beforeRevision",
  "afterRevision",
  "registryRevision",
  "expectedRegistryRevision",
]);
function selectedBounds(
  value: unknown,
  limits: PluginHostLimits,
  depth = 1,
  field = "",
  strict = false,
): boolean {
  if (typeof value === "string")
    return !idFields.has(field) || text(value, limits.identifierBytes, 1);
  if (value === null || typeof value !== "object") return true;
  if (depth > limits.nesting) return false;
  if (field === "input") return json(value, limits, depth);
  // A handler's output is bounded by the frame, like an effect's result.
  if (field === "output") return json(value, limits, depth, limits.frameBytes);
  if (Array.isArray(value))
    return list(
      value,
      (item) => selectedBounds(item, limits, depth + 1, "", strict),
      limits.collectionEntries,
    );
  return (
    object(value) &&
    (!strict || Object.keys(value).length <= limits.collectionEntries) &&
    Object.entries(value).every(([key, item]) =>
      selectedBounds(item, limits, depth + 1, key, strict),
    )
  );
}
class InvalidFrame extends TypeError {}
function invalid(): never {
  throw new InvalidFrame("invalid plugin host frame");
}

function guardFor(table: Readonly<Record<string, Guard | undefined>>, name: string) {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}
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
  const methodName = typeof value["method"] === "string" ? value["method"] : context.responseMethod;
  const required = methodName && routeFeature(methodName);
  if (required && !selectedBounds(value, limits, 1, "", true)) return invalid();
  if (
    required &&
    (context.protocol?.major !== 1 ||
      context.protocol.minor !== 1 ||
      !context.features?.includes("host.supervision.v1") ||
      !context.features.includes(required))
  )
    return invalid();
  if (
    methodName === "host.effect.admit" &&
    object(value["params"]) &&
    isChildWorkEffect(value["params"]["effect"]) &&
    !context.features?.includes("host.child-work.v1")
  )
    return invalid();
  if (
    required === "host.contributions.v1" &&
    methodName !== "host.contributions.negotiate" &&
    (!context.contributionMode ||
      context.contributionMode.protocol.major !== 1 ||
      context.contributionMode.protocol.minor !== 1 ||
      !context.contributionMode.features.includes("contribution.registry.v1"))
  )
    return invalid();
  if (
    required &&
    context.contributionMode &&
    !fitsContributionEnvelope(value, context.contributionMode)
  )
    return invalid();
  if (methodName === "plugin.invoke" && Object.hasOwn(value, "method") && object(value["params"])) {
    const routed =
      context.protocol?.major === 1 &&
      context.protocol.minor === 1 &&
      context.features?.some((item) => item !== "host.supervision.v1");
    if (
      routed
        ? !isPluginHostId(value["params"]["occurrenceId"])
        : Object.hasOwn(value["params"], "occurrenceId")
    )
      return invalid();
  }
  if (!Object.hasOwn(value, "method")) {
    if (
      required &&
      methodName &&
      methodName.startsWith("host.") !== (context.direction === "host-to-plugin")
    )
      return invalid();
    if (context.responseId !== undefined && value["id"] !== context.responseId) return invalid();
    if (object(value["result"]) && context.responseParams && object(context.responseParams)) {
      for (const key of [
        "instanceId",
        "occurrenceId",
        "actionId",
        "invocationId",
        "observationId",
        "subscriptionId",
      ])
        if (
          Object.hasOwn(context.responseParams, key) &&
          Object.hasOwn(value["result"], key) &&
          Reflect.get(context.responseParams, key) !== value["result"][key]
        )
          return invalid();
    }
  }
  if (Object.hasOwn(value, "method")) {
    const method = value["method"];
    if (typeof method !== "string") return invalid();
    if (Object.hasOwn(value, "id")) {
      const allowed =
        context.direction === "plugin-to-host"
          ? [
              "host.handshake",
              "host.ready",
              ...Object.keys(routeParams(context)).filter((item) => item.startsWith("host.")),
            ]
          : [
              "plugin.invoke",
              "plugin.cancel",
              "plugin.ping",
              "plugin.shutdown",
              "plugin.observe",
              "plugin.observe.cancel",
              "plugin.view.action",
            ];
      if (
        !allowed.includes(method) ||
        !(Object.hasOwn(params, method) || Object.hasOwn(routeParams(context), method)) ||
        !shape(value, {
          jsonrpc: oneOf("2.0"),
          id: requestId,
          method: oneOf(method),
          params: guardFor(params, method) ?? routeParams(context)[method] ?? (() => false),
        })
      )
        return invalid();
    } else {
      const allowed =
        context.direction === "plugin-to-host"
          ? [
              "plugin.diagnostic",
              "plugin.job.update",
              "plugin.channel.connect",
              "plugin.channel.send",
              "plugin.channel.close",
              "plugin.channel.inbound",
              "plugin.channel.answer",
            ]
          : [
              "host.authority.changed",
              "host.events.closed",
              "plugin.job.stop",
              "plugin.job.input",
              "plugin.channel.event",
              "plugin.channel.wake",
              "plugin.channel.reply",
              "plugin.channel.approval",
            ];
      if (
        !allowed.includes(method) ||
        !shape(value, {
          jsonrpc: oneOf("2.0"),
          method: oneOf(method),
          params: guardFor(notifications, method) ?? (() => false),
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
        result:
          results[context.responseMethod] ??
          routeResults(context)[context.responseMethod] ??
          (() => false),
      })
    )
      return invalid();
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the shape checks above admit exactly the envelope variants
  return value as unknown as PluginHostEnvelope;
}
/**
 * Names the first value host JSON cannot carry (fraction, non-finite or unsafe number, undefined,
 * function, nesting past `nesting`) with its path, so a plugin author sees why a frame is refused.
 */
export function hostJsonFault(
  value: unknown,
  path = "$",
  nesting: number = PLUGIN_HOST_BOOTSTRAP_LIMITS.nesting,
  depth = 0,
): string | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number")
    return Number.isSafeInteger(value)
      ? undefined
      : `${path}=${value} is not a safe integer (host JSON has no fractions; send text or integer units)`;
  if (typeof value !== "object") return `${path} is ${typeof value}, which host JSON cannot carry`;
  if (depth >= nesting) return `${path} is nested deeper than ${nesting} levels`;
  for (const [key, item] of Object.entries(value)) {
    const found = hostJsonFault(
      item,
      Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`,
      nesting,
      depth + 1,
    );
    if (found) return found;
  }
  return undefined;
}
/**
 * Names the channel frame a host would refuse for its fields (a text past its byte limit, a lone
 * surrogate, an id of the wrong shape), so the package fails it locally instead of being shut down.
 */
export function channelFrameFault(
  value: PluginHostEnvelope | { readonly method: string } | { readonly result: unknown },
): string | undefined {
  if (!("method" in value) || !value.method.startsWith("plugin.channel.")) return undefined;
  const guard = guardFor(notifications, value.method);
  return guard?.("params" in value ? value.params : undefined)
    ? undefined
    : `${value.method} has a field the host would refuse (text over ${CHANNEL_TEXT_BYTES} bytes, data over ${CHANNEL_DATA_BYTES} bytes, or an invalid id)`;
}
function explainFraction(cause: unknown, parsed: unknown): unknown {
  if (!(cause instanceof InvalidFrame)) return cause;
  const found = hostJsonFault(parsed);
  return found ? new TypeError(`invalid plugin host frame: ${found}`) : cause;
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
  const parsed = parseControlFrame(frame).value;
  let value: PluginHostEnvelope;
  try {
    value = validate(parsed, context);
  } catch (cause) {
    throw explainFraction(cause, parsed);
  }
  const method = "method" in value ? value.method : context.responseMethod;
  if (
    method &&
    routeFeature(method) &&
    context.contributionMode &&
    frame.length > context.contributionMode.limits.frameBytes
  )
    return invalid();
  return value;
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
  supportedCapabilities?: ReadonlySet<string>,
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
  const selectedProtocol =
    request.params.protocols.find((item) => item.major === 1 && item.minor === 1) ??
    request.params.protocols.find((item) => item.major === 1 && item.minor === 0);
  if (!selectedProtocol) return refuse("unsupported-version");
  const offeredFeatures = [...request.params.requiredFeatures, ...request.params.optionalFeatures];
  const supports = (item: string): item is PluginHostFeature =>
    feature(item) &&
    (supportedCapabilities ? supportedCapabilities.has(item) : item === "host.supervision.v1") &&
    (item === "host.supervision.v1" ||
      (selectedProtocol.minor === 1 && offeredFeatures.includes("host.supervision.v1")));
  if (request.params.requiredFeatures.some((item) => !supports(item)))
    return refuse("unsupported-required-feature");
  const limits: PluginHostLimits = {
    frameBytes: Math.min(policy.frameBytes, request.params.limits.frameBytes),
    nesting: Math.min(policy.nesting, request.params.limits.nesting),
    identifierBytes: Math.min(policy.identifierBytes, request.params.limits.identifierBytes),
    collectionEntries: Math.min(policy.collectionEntries, request.params.limits.collectionEntries),
  };
  const selectedFeatures = [...new Set(offeredFeatures.filter(supports))];
  // Routed occurrences use UUIDs; refuse unusable bounds before readiness.
  if (
    limits.identifierBytes < 36 &&
    selectedFeatures.some((item) => item !== "host.supervision.v1")
  )
    return refuse("limit-exceeded");
  const selected: PluginHostSuccess<"host.handshake"> = {
    jsonrpc: "2.0",
    id: request.id,
    result: {
      protocol: selectedProtocol,
      hostVersion,
      instance,
      features: selectedFeatures,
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

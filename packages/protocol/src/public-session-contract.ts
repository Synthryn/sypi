import { encodeRpcNotification, encodeRpcRequest, encodeRpcResponse } from "./rpc-envelope.ts";
import { parseControlFrame, type ControlValue } from "./session-contract.ts";
import {
  captureContributionSnapshotBase,
  type ContributionSnapshot,
} from "./plugin-contribution-snapshot.ts";
import { fitsContributionEnvelope } from "./plugin-contribution-validation.ts";
import { type ContributionMode } from "./plugin-contribution-contract.ts";
import { isPluginHostJson } from "./plugin-host-guards.ts";
import {
  type Schema,
  type Infer,
  invalid,
  literal,
  integer,
  text,
  object,
  array,
  union,
  id,
  label,
  identity,
  limits,
} from "./public-session-schema.ts";
import { nodes } from "./public-session-nodes.ts";
import {
  binding,
  eventEnvelope,
  repairReason,
  handshake,
  contributionSnapshot,
} from "./public-session-views.ts";
import {
  methods,
  type PublicMethod,
  type PublicParams,
  type PublicResult,
  type PublicRequest,
  type PublicLimits,
  type PublicEventEnvelope,
  type PublicViewBinding,
} from "./public-session-methods.ts";
import {
  errorKinds,
  type PublicErrorKind,
  PublicWireError,
  refuse,
  same,
  toWire,
} from "./public-session-errors.ts";
import { isRecord, oneOf } from "./value-guards.ts";
import { validatePublicBindings } from "./public-session-bindings.ts";

export interface PublicDecodeContext {
  readonly protocol: { readonly major: number; readonly minor: number };
  readonly features: readonly string[];
  readonly contributionMode?: ContributionMode;
}
function requireEventVersion(envelope: PublicEventEnvelope, context?: PublicDecodeContext): void {
  const selected = context?.protocol;
  if (
    envelope.version.major !== (selected?.major ?? 1) ||
    envelope.version.minor !== (selected?.minor ?? 0)
  )
    return refuse("unsupported-version");
}
function requireRoute(method: string, context?: PublicDecodeContext): void {
  const feature =
    method === "client.command.invoke"
      ? "plugin.commands.v1"
      : method === "client.contributions.snapshot" ||
          method === "runtime.contributions.changed" ||
          method === "runtime.contributions.stale"
        ? "plugin.contributions.v1"
        : undefined;
  if (
    feature &&
    (context?.protocol.major !== 1 ||
      context.protocol.minor !== 1 ||
      !context.features.includes(feature))
  )
    return refuse("unsupported-required-feature");
}
function validateContributionReplacement(
  value: {
    readonly snapshot: ContributionSnapshot;
    readonly viewBindings: readonly PublicViewBinding[];
  },
  context?: PublicDecodeContext,
): void {
  const mode = context?.contributionMode;
  if (
    !mode ||
    mode.protocol.major !== 1 ||
    mode.protocol.minor !== 1 ||
    !mode.features.includes("contribution.registry.v1") ||
    !captureContributionSnapshotBase(value.snapshot, mode)
  )
    return invalid();
  const views = value.snapshot.deliveries.flatMap(({ delivery }) =>
    "view" in delivery ? [delivery.view] : [],
  );
  if (views.length !== value.viewBindings.length) return invalid();
  const seen = new Set<string>();
  for (const local of value.viewBindings) {
    const current = views.find(
      (item) =>
        same(item.scope, local.scope) &&
        same(item.target, local.target) &&
        same(item.execution, local.execution),
    );
    const key = JSON.stringify([local.scope, local.target, local.execution]);
    if (seen.has(key)) return invalid();
    seen.add(key);
    if (!current) return refuse("stale-target");
    const interactive = nodes(current.root).filter((item) =>
      ["button", "choice", "input"].includes(item.kind),
    );
    if (
      local.actions.length !== interactive.length ||
      interactive.some((item) => !local.actions.some((entry) => entry.nodeId === item.nodeId))
    )
      return invalid();
  }
}
export const PUBLIC_BOOTSTRAP_LIMITS: PublicLimits = {
  frameBytes: 65_536,
  nesting: 16,
  identifierBytes: 256,
  collectionEntries: 128,
};

/** `methods[method].result` is the schema for exactly this method, so a match types its output. */
function isResultOf<N extends PublicMethod>(
  method: PublicMethod,
  expected: N,
  _result: unknown,
): _result is PublicResult<N> {
  return method === expected;
}
function isMethod(value: unknown): value is PublicMethod {
  return typeof value === "string" && Object.hasOwn(methods, value);
}
function methodName(value: unknown): PublicMethod {
  return isMethod(value) ? value : invalid();
}
function bounded(frame: Uint8Array, selected: PublicLimits): ControlValue {
  limits(selected);
  if (frame.byteLength > selected.frameBytes) return refuse("limit-exceeded");
  const value = parseControlFrame(frame).value;
  // Only these schema fields carry Id/Rev/Feature values; enum and text fields do not.
  const identifierFields = new Set([
    "id",
    "runtimeId",
    "historyId",
    "sessionId",
    "profileId",
    "runId",
    "generation",
    "configRevision",
    "operationId",
    "submissionId",
    "workspaceId",
    "expectedContentRevision",
    "approvalId",
    "nonce",
    "actionRevision",
    "pluginId",
    "pluginGeneration",
    "viewId",
    "viewRevision",
    "nodeId",
    "selectedId",
    "actionId",
    "actionNonce",
    "registryRevision",
    "connectionId",
    "peerId",
    "attachmentId",
    "expectedConfigRevision",
    "subscriptionId",
    "expectedRegistryRevision",
    "registrationId",
    "expectedRevision",
    "optionId",
    "declaredId",
    "features",
    "requiredFeatures",
    "optionalFeatures",
  ]);
  const visit = (item: ControlValue, depth: number, field = "") => {
    if (
      typeof item === "string" &&
      identifierFields.has(field) &&
      Buffer.byteLength(item, "utf8") > selected.identifierBytes
    )
      return refuse("limit-exceeded");
    if (item === null || typeof item !== "object") return;
    if (depth >= selected.nesting) return refuse("limit-exceeded");
    if (Array.isArray(item)) {
      if (item.length > selected.collectionEntries) return refuse("limit-exceeded");
      for (const child of item) visit(child, depth + 1, field);
    } else
      for (const [key, child] of Object.entries(item)) {
        if (child === undefined) return invalid();
        visit(child, depth + 1, key);
      }
  };
  visit(value, 0);
  return value;
}

/** Incoming notifications are diagnostic-only, including unsupported methods or bad params. */
export function parsePublicInbound(
  frame: Uint8Array,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicRequest | null {
  let value: ControlValue;
  try {
    value = bounded(frame, selected);
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32700, null);
    throw error;
  }
  if (isRecord(value)) {
    const fields = value;
    if (
      fields["jsonrpc"] === "2.0" &&
      typeof fields["method"] === "string" &&
      !Object.hasOwn(fields, "id")
    )
      return null;
  }
  return parsePublicRequest(frame, selected, context);
}
export function parsePublicRequest(
  frame: Uint8Array,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicRequest {
  let value: ControlValue;
  try {
    value = bounded(frame, selected);
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32700, null);
    throw error;
  }
  let envelope;
  try {
    envelope = object({
      jsonrpc: literal("2.0"),
      id,
      method: text(256, 1),
      params: (input: unknown) => (input === undefined ? invalid() : input),
    })(value);
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32600, null);
    throw error;
  }
  if (!Object.hasOwn(methods, envelope.method)) throw new PublicWireError(-32601, envelope.id);
  const method = methodName(envelope.method);
  requireRoute(method, context);
  try {
    const params = methods[method].params(envelope.params);
    if (
      method === "client.command.invoke" &&
      !("arguments" in params && isPluginHostJson(params.arguments, selected))
    )
      return invalid();
    if (
      method.endsWith("handshake") &&
      !(
        "peer" in params &&
        params.peer.kind === (method === "client.handshake" ? "client" : "plugin")
      )
    )
      return invalid();
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `methods[method].params` is the schema for exactly this method
    return { ...envelope, method, params } as PublicRequest;
  } catch (error) {
    if (error instanceof SyntaxError) throw new PublicWireError(-32602, envelope.id);
    throw error;
  }
}
export function encodePublicRequest<M extends PublicMethod>(
  method: M,
  requestId: string,
  params: PublicParams<M>,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): Uint8Array {
  const frame = encodeRpcRequest(method, id(requestId), toWire(methods[method].params(params)));
  parsePublicRequest(frame, selected, context);
  return frame;
}
export function parsePublicResult<M extends PublicMethod>(
  method: M,
  frame: Uint8Array,
  expectedId: string,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicResult<M> {
  const envelope = object({
    jsonrpc: literal("2.0"),
    id,
    result: (input: unknown) => input ?? invalid(),
  })(bounded(frame, selected));
  if (envelope.id !== id(expectedId)) return invalid();
  requireRoute(method, context);
  const parsed = methods[method].result(envelope.result);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `methods[method].result` is the schema for exactly this method
  const result = parsed as PublicResult<M>;
  if (isResultOf(method, "client.contributions.snapshot", result)) {
    const replacement = result;
    if (
      !context?.contributionMode ||
      frame.length > context.contributionMode.limits.frameBytes ||
      !fitsContributionEnvelope(envelope, context.contributionMode)
    )
      return invalid();
    validateContributionReplacement(replacement, context);
  }
  if (isResultOf(method, "client.session.replay", result)) {
    const replay = result;
    if (replay.kind === "events")
      for (const replayEvent of replay.events) requireEventVersion(replayEvent, context);
    if (
      replay.kind === "events" &&
      replay.events.some((item) => !same(item.identity, replay.identity))
    )
      return refuse("stale-identity");
  }
  if (
    isResultOf(method, "client.handshake", result) ||
    isResultOf(method, "plugin.handshake", result)
  ) {
    const negotiated = result;
    if (
      negotiated.features.some(
        (feature) =>
          !supportedFeatures.includes(feature) ||
          (negotiated.protocol.minor === 0 && feature.startsWith("plugin.")),
      )
    )
      return refuse("unsupported-required-feature");
  }
  if (
    isResultOf(method, "client.session.open", result) ||
    isResultOf(method, "client.session.snapshot", result)
  ) {
    const installed = result;
    validatePublicBindings(installed.snapshot, installed.viewBindings);
    if (
      isResultOf(method, "client.session.open", result) &&
      !same(result.identity, installed.snapshot.identity)
    )
      return refuse("stale-identity");
  }
  return result;
}
export function encodePublicResult<M extends PublicMethod>(
  method: M,
  requestId: string,
  result: PublicResult<M>,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): Uint8Array {
  const frame = encodeRpcResponse(id(requestId), {
    result: toWire(methods[method].result(result)),
  });
  parsePublicResult(method, frame, requestId, selected, context);
  return frame;
}
const notification = union(
  object({
    jsonrpc: literal("2.0"),
    method: literal("runtime.contributions.changed"),
    params: object({
      subscriptionId: id,
      snapshot: contributionSnapshot,
      viewBindings: array(binding),
    }),
  }),
  // The registry moved but spans pages, so it is not sent: the client reads it again, page by page.
  object({
    jsonrpc: literal("2.0"),
    method: literal("runtime.contributions.stale"),
    params: object({ subscriptionId: id }),
  }),
  object({
    jsonrpc: literal("2.0"),
    method: literal("runtime.session.event"),
    params: object({ subscriptionId: id, frame: eventEnvelope }),
  }),
  object({
    jsonrpc: literal("2.0"),
    method: literal("runtime.session.repair"),
    params: object({
      subscriptionId: id,
      identity,
      reason: union(repairReason, literal("overflow")),
    }),
  }),
);
export type PublicNotification = Infer<typeof notification>;
export function parsePublicNotification(
  frame: Uint8Array,
  selected?: PublicLimits,
): Exclude<
  PublicNotification,
  { readonly method: "runtime.contributions.changed" | "runtime.contributions.stale" }
>;
export function parsePublicNotification(
  frame: Uint8Array,
  selected: PublicLimits | undefined,
  context: PublicDecodeContext | undefined,
): PublicNotification;
export function parsePublicNotification(
  frame: Uint8Array,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): PublicNotification {
  const value = notification(bounded(frame, selected));
  requireRoute(value.method, context);
  if (value.method === "runtime.session.event") requireEventVersion(value.params.frame, context);
  if (value.method === "runtime.contributions.changed") {
    if (
      !context?.contributionMode ||
      frame.length > context.contributionMode.limits.frameBytes ||
      !fitsContributionEnvelope(value, context.contributionMode)
    )
      return invalid();
    validateContributionReplacement(value.params, context);
  }
  return value;
}
export function encodePublicNotification(
  value: PublicNotification,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
  context?: PublicDecodeContext,
): Uint8Array {
  const parsed = notification(value);
  const frame = encodeRpcNotification(parsed.method, toWire(parsed.params));
  parsePublicNotification(frame, selected, context);
  return frame;
}
const errorKind: Schema<PublicErrorKind> = (value) =>
  oneOf(errorKinds, value) ? value : invalid();
const errorData = object({ kind: errorKind });
const errorShape: Schema<{
  readonly code: number;
  readonly message: string;
  readonly data?: Infer<typeof errorData>;
}> = (value) => {
  if (!isRecord(value)) return invalid();
  const input = value;
  return Object.hasOwn(input, "data")
    ? object({ code: integer(Number.MIN_SAFE_INTEGER), message: label, data: errorData })(input)
    : object({ code: integer(Number.MIN_SAFE_INTEGER), message: label })(input);
};
export function parsePublicFailure(frame: Uint8Array, selected = PUBLIC_BOOTSTRAP_LIMITS) {
  return object({ jsonrpc: literal("2.0"), id: union(id, literal(null)), error: errorShape })(
    bounded(frame, selected),
  );
}
export function encodePublicFailure(
  requestId: string | null,
  error: Infer<typeof errorShape>,
  selected = PUBLIC_BOOTSTRAP_LIMITS,
): Uint8Array {
  const frame = encodeRpcResponse(requestId === null ? null : id(requestId), { error });
  parsePublicFailure(frame, selected);
  return frame;
}

/** Descriptive negotiation only; transport authentication must already have happened elsewhere. */
const supportedFeatures: readonly string[] = [
  "core.session.v1",
  "core.events.v1",
  "core.file-approval.v1",
  "view.declarative.v1",
  "plugin.commands.v1",
  "plugin.contributions.v1",
  "view.rich.table.v1",
];
export function negotiatePublicHandshake(
  input: PublicParams<"client.handshake">,
): Pick<PublicResult<"client.handshake">, "protocol" | "features" | "interactions" | "limits"> {
  const peer = handshake(input);
  const minor = peer.protocols.some((item) => item.major === 1 && item.minor === 1)
    ? 1
    : peer.protocols.some((item) => item.major === 1 && item.minor === 0)
      ? 0
      : undefined;
  if (minor === undefined) return refuse("unsupported-version");
  const supports = (feature: string) =>
    supportedFeatures.includes(feature) && (minor === 1 || !feature.startsWith("plugin."));
  if (peer.requiredFeatures.some((item) => !supports(item)))
    return refuse("unsupported-required-feature");
  const features = [...peer.requiredFeatures, ...peer.optionalFeatures.filter(supports)];
  return {
    protocol: { major: 1, minor },
    features,
    interactions: [...peer.requiredInteractions, ...peer.optionalInteractions],
    limits: peer.limits,
  };
}

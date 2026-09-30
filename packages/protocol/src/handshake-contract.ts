/** Local qualification only; this is not a supported wire schema or grant. */
import { parseControlFrame, type ControlObject, type ControlValue } from "./session-contract.ts";

export interface ExecutionIdentity {
  readonly profileId: string;
  readonly runId: string;
  readonly generation: string;
  readonly configRevision: string;
}

interface HandshakeParams {
  readonly sequenceId: string;
  readonly protocol: { readonly major: number; readonly minor: number };
  readonly applicationVersion: {
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
  };
  readonly execution: ExecutionIdentity;
  readonly requestedCapabilities: readonly string[];
  readonly offeredFeatureCapabilities: readonly string[];
  readonly supportedUiInteractionTypes: readonly string[];
  /** Peer assertions only; neither this reference nor these claims authenticate or grant access. */
  readonly authenticationContext: {
    readonly reference: string;
    readonly claims: readonly string[];
  };
  readonly agentRunClaim?: boolean;
}

interface HandshakeSupport {
  readonly protocol: { readonly major: number; readonly minor: number };
  readonly featureCapabilities: readonly string[];
  readonly uiInteractionTypes: readonly string[];
}

export type HandshakeRequest =
  | {
      readonly jsonrpc: "2.0";
      readonly id: string;
      readonly params: HandshakeParams & {
        readonly peer: { readonly kind: "client"; readonly id: string };
      };
      readonly method: "client.handshake";
    }
  | {
      readonly jsonrpc: "2.0";
      readonly id: string;
      readonly params: HandshakeParams & {
        readonly peer: { readonly kind: "plugin"; readonly id: string };
      };
      readonly method: "plugin.handshake";
    };

export interface CancellationTarget {
  readonly execution: ExecutionIdentity;
  readonly requestId: string;
  readonly sequenceId: string;
}

interface CancellationRequest {
  readonly jsonrpc: "2.0";
  readonly id: string;
  readonly method: "client.session.cancel" | "plugin.session.cancel";
  readonly params: { readonly target: CancellationTarget };
}

interface ApprovalRequest {
  readonly jsonrpc: "2.0";
  readonly id: string;
  readonly method: "client.approval.decide";
  readonly params: {
    readonly execution: ExecutionIdentity;
    readonly nonce: string;
    readonly decision: "approve" | "deny";
  };
}

export type ContractError =
  | { readonly code: "invalid-frame" }
  | { readonly code: "invalid-handshake" }
  | { readonly code: "unsupported-major"; readonly offered: number; readonly supported: number }
  | { readonly code: "unsupported-minor"; readonly offered: number; readonly supported: number }
  | { readonly code: "unsupported-capability"; readonly capability: string }
  | { readonly code: "unsupported-interaction"; readonly interactionType: string }
  | { readonly code: "execution-mismatch" }
  | { readonly code: "invalid-cancellation" }
  | { readonly code: "cancellation-target-mismatch" }
  | { readonly code: "invalid-approval" }
  | { readonly code: "approval-nonce-mismatch" };

type Outcome<TRequest, TValue> =
  | { readonly status: "admitted"; readonly request: TRequest; readonly value: TValue }
  | { readonly status: "rejected"; readonly error: ContractError };

function isArray(value: ControlValue): value is readonly ControlValue[] {
  return Array.isArray(value);
}

function asObject(value: ControlValue | undefined): ControlObject | undefined {
  if (value === undefined || value === null || typeof value !== "object" || isArray(value)) {
    return undefined;
  }
  return value;
}

function exactKeys(
  value: ControlObject,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  );
}

function nonEmptyString(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function nonNegativeSafeInteger(value: ControlValue | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function executionIdentity(value: ControlValue | undefined): ExecutionIdentity | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["profileId", "runId", "generation", "configRevision"])) {
    return undefined;
  }
  const profileId = nonEmptyString(fields["profileId"]);
  const runId = nonEmptyString(fields["runId"]);
  const generation = nonEmptyString(fields["generation"]);
  const configRevision = nonEmptyString(fields["configRevision"]);
  if (!profileId || !runId || !generation || !configRevision) return undefined;
  return { profileId, runId, generation, configRevision };
}

function sameExecution(left: ExecutionIdentity, right: ExecutionIdentity): boolean {
  return (
    left.profileId === right.profileId &&
    left.runId === right.runId &&
    left.generation === right.generation &&
    left.configRevision === right.configRevision
  );
}

function readRequest(frame: Uint8Array): ControlObject | undefined {
  try {
    return asObject(parseControlFrame(frame).value);
  } catch {
    return undefined;
  }
}

function readStringArray(value: ControlValue | undefined): readonly string[] | undefined {
  if (value === undefined || !isArray(value)) return undefined;
  const result: string[] = [];
  for (const entry of value) {
    const item = nonEmptyString(entry);
    if (item === undefined) return undefined;
    result.push(item);
  }
  return result;
}

function applicationVersion(
  value: ControlValue | undefined,
): { readonly major: number; readonly minor: number; readonly patch: number } | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["major", "minor", "patch"])) return undefined;
  const major = fields["major"];
  const minor = fields["minor"];
  const patch = fields["patch"];
  if (
    !nonNegativeSafeInteger(major) ||
    !nonNegativeSafeInteger(minor) ||
    !nonNegativeSafeInteger(patch)
  ) {
    return undefined;
  }
  return { major, minor, patch };
}

function authenticationContext(
  value: ControlValue | undefined,
): { readonly reference: string; readonly claims: readonly string[] } | undefined {
  const fields = asObject(value);
  if (!fields || !exactKeys(fields, ["reference", "claims"])) return undefined;
  const reference = nonEmptyString(fields["reference"]);
  const claims = readStringArray(fields["claims"]);
  return reference === undefined || claims === undefined ? undefined : { reference, claims };
}

function handshakeRequest(root: ControlObject): HandshakeRequest | undefined {
  if (!root || !exactKeys(root, ["jsonrpc", "id", "method", "params"])) return undefined;
  const id = nonEmptyString(root["id"]);
  const method = root["method"];
  const params = asObject(root["params"]);
  if (root["jsonrpc"] !== "2.0" || id === undefined || !params) return undefined;
  if (
    !exactKeys(
      params,
      [
        "sequenceId",
        "protocol",
        "applicationVersion",
        "execution",
        "peer",
        "requestedCapabilities",
        "offeredFeatureCapabilities",
        "supportedUiInteractionTypes",
        "authenticationContext",
      ],
      ["agentRunClaim"],
    )
  ) {
    return undefined;
  }

  const sequenceId = nonEmptyString(params["sequenceId"]);
  const protocol = asObject(params["protocol"]);
  const appVersion = applicationVersion(params["applicationVersion"]);
  const execution = executionIdentity(params["execution"]);
  const peer = asObject(params["peer"]);
  const requestedCapabilities = readStringArray(params["requestedCapabilities"]);
  const offeredFeatureCapabilities = readStringArray(params["offeredFeatureCapabilities"]);
  const supportedUiInteractionTypes = readStringArray(params["supportedUiInteractionTypes"]);
  const authContext = authenticationContext(params["authenticationContext"]);
  const protocolMajor = protocol?.["major"];
  const protocolMinor = protocol?.["minor"];
  const peerKind = peer?.["kind"];
  const peerId = nonEmptyString(peer?.["id"]);
  const hasAgentRunClaim = Object.hasOwn(params, "agentRunClaim");
  const agentRunClaim = hasAgentRunClaim ? params["agentRunClaim"] : undefined;

  if (
    sequenceId === undefined ||
    !protocol ||
    !exactKeys(protocol, ["major", "minor"]) ||
    !nonNegativeSafeInteger(protocolMajor) ||
    !nonNegativeSafeInteger(protocolMinor) ||
    appVersion === undefined ||
    execution === undefined ||
    !peer ||
    !exactKeys(peer, ["kind", "id"]) ||
    peerId === undefined ||
    requestedCapabilities === undefined ||
    offeredFeatureCapabilities === undefined ||
    supportedUiInteractionTypes === undefined ||
    authContext === undefined ||
    (hasAgentRunClaim && typeof agentRunClaim !== "boolean")
  ) {
    return undefined;
  }

  const protocolVersion = { major: protocolMajor, minor: protocolMinor };
  const commonParams = {
    sequenceId,
    protocol: protocolVersion,
    applicationVersion: appVersion,
    execution,
    requestedCapabilities,
    offeredFeatureCapabilities,
    supportedUiInteractionTypes,
    authenticationContext: authContext,
    ...(hasAgentRunClaim ? { agentRunClaim: agentRunClaim as boolean } : {}),
  };
  if (method === "client.handshake" && peerKind === "client") {
    return {
      jsonrpc: "2.0",
      id,
      method,
      params: { ...commonParams, peer: { kind: "client", id: peerId } },
    };
  }
  if (method === "plugin.handshake" && peerKind === "plugin") {
    return {
      jsonrpc: "2.0",
      id,
      method,
      params: { ...commonParams, peer: { kind: "plugin", id: peerId } },
    };
  }
  return undefined;
}

/** Validates a probe handshake before invoking the caller's admission callback. */
export function admitHandshakeFrame<T>(
  frame: Uint8Array,
  supported: HandshakeSupport,
  expectedExecution: ExecutionIdentity,
  admit: (request: HandshakeRequest) => T,
): Outcome<HandshakeRequest, T> {
  const parsed = readRequest(frame);
  if (parsed === undefined) return { status: "rejected", error: { code: "invalid-frame" } };
  const request = handshakeRequest(parsed);
  if (request === undefined) return { status: "rejected", error: { code: "invalid-handshake" } };
  const offeredMajor = request.params.protocol.major;
  if (offeredMajor !== supported.protocol.major) {
    return {
      status: "rejected",
      error: {
        code: "unsupported-major",
        offered: offeredMajor,
        supported: supported.protocol.major,
      },
    };
  }
  const offeredMinor = request.params.protocol.minor;
  if (offeredMinor > supported.protocol.minor) {
    return {
      status: "rejected",
      error: {
        code: "unsupported-minor",
        offered: offeredMinor,
        supported: supported.protocol.minor,
      },
    };
  }
  if (!sameExecution(request.params.execution, expectedExecution)) {
    return { status: "rejected", error: { code: "execution-mismatch" } };
  }
  const unsupportedCapability = request.params.offeredFeatureCapabilities.find(
    (capability) => !supported.featureCapabilities.includes(capability),
  );
  if (unsupportedCapability !== undefined) {
    return {
      status: "rejected",
      error: { code: "unsupported-capability", capability: unsupportedCapability },
    };
  }
  const unsupportedInteraction = request.params.supportedUiInteractionTypes.find(
    (interactionType) => !supported.uiInteractionTypes.includes(interactionType),
  );
  if (unsupportedInteraction !== undefined) {
    return {
      status: "rejected",
      error: { code: "unsupported-interaction", interactionType: unsupportedInteraction },
    };
  }
  return { status: "admitted", request, value: admit(request) };
}

function cancellationRequest(frame: Uint8Array): CancellationRequest | undefined {
  const root = readRequest(frame);
  if (!root || !exactKeys(root, ["jsonrpc", "id", "method", "params"])) return undefined;
  const id = nonEmptyString(root["id"]);
  const method = root["method"];
  const params = asObject(root["params"]);
  if (root["jsonrpc"] !== "2.0" || id === undefined || !params || !exactKeys(params, ["target"])) {
    return undefined;
  }
  const target = asObject(params["target"]);
  if (!target || !exactKeys(target, ["execution", "requestId", "sequenceId"])) return undefined;
  const execution = executionIdentity(target["execution"]);
  const requestId = nonEmptyString(target["requestId"]);
  const sequenceId = nonEmptyString(target["sequenceId"]);
  if (!execution || !requestId || !sequenceId) return undefined;
  if (method !== "client.session.cancel" && method !== "plugin.session.cancel") return undefined;
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: { target: { execution, requestId, sequenceId } },
  };
}

/** Admits cancellation only for the exact execution and request target. */
export function admitCancellationFrame<T>(
  frame: Uint8Array,
  expectedTarget: CancellationTarget,
  cancel: (request: CancellationRequest) => T,
): Outcome<CancellationRequest, T> {
  const request = cancellationRequest(frame);
  if (request === undefined) {
    return { status: "rejected", error: { code: "invalid-cancellation" } };
  }
  if (!sameExecution(request.params.target.execution, expectedTarget.execution)) {
    return { status: "rejected", error: { code: "execution-mismatch" } };
  }
  if (
    request.params.target.requestId !== expectedTarget.requestId ||
    request.params.target.sequenceId !== expectedTarget.sequenceId
  ) {
    return { status: "rejected", error: { code: "cancellation-target-mismatch" } };
  }
  return { status: "admitted", request, value: cancel(request) };
}

function approvalRequest(frame: Uint8Array): ApprovalRequest | undefined {
  const root = readRequest(frame);
  if (!root || !exactKeys(root, ["jsonrpc", "id", "method", "params"])) return undefined;
  const id = nonEmptyString(root["id"]);
  const params = asObject(root["params"]);
  if (
    root["jsonrpc"] !== "2.0" ||
    root["method"] !== "client.approval.decide" ||
    id === undefined ||
    !params ||
    !exactKeys(params, ["execution", "nonce", "decision"])
  ) {
    return undefined;
  }
  const execution = executionIdentity(params["execution"]);
  const nonce = nonEmptyString(params["nonce"]);
  const decision = params["decision"];
  if (
    execution === undefined ||
    nonce === undefined ||
    (decision !== "approve" && decision !== "deny")
  ) {
    return undefined;
  }
  return {
    jsonrpc: "2.0",
    id,
    method: "client.approval.decide",
    params: { execution, nonce, decision },
  };
}

/** Admits an approval response only for its exact execution and outstanding nonce. */
export function admitApprovalFrame<T>(
  frame: Uint8Array,
  expectedExecution: ExecutionIdentity,
  expectedNonce: string,
  decide: (request: ApprovalRequest) => T,
): Outcome<ApprovalRequest, T> {
  const request = approvalRequest(frame);
  if (request === undefined) {
    return { status: "rejected", error: { code: "invalid-approval" } };
  }
  if (!sameExecution(request.params.execution, expectedExecution)) {
    return { status: "rejected", error: { code: "execution-mismatch" } };
  }
  if (request.params.nonce !== expectedNonce) {
    return { status: "rejected", error: { code: "approval-nonce-mismatch" } };
  }
  return { status: "admitted", request, value: decide(request) };
}

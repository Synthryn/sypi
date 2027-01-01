import { createHash } from "node:crypto";
import type {
  EventHistoryIdentity,
  EventProjection,
  EventEnvelope,
  LifecycleEvent,
} from "../../../../protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcResponse,
  type RpcCallEnvelope,
  type RpcParams,
} from "../../../../protocol/src/rpc-envelope.ts";
import {
  parseControlValue,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type { RuntimeEvent } from "./private-rules.ts";
import type { PrivateRuntimeStopTarget } from "./runtime-state.ts";

export function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

export function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

export function objectParams(
  value: RpcParams | undefined,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  if (!isRecord(value) || !exactKeys(value, keys)) return undefined;
  return value;
}

export function objectParamsWithOptional(
  value: RpcParams | undefined,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !allowed.has(key))
  ) {
    return undefined;
  }
  return value;
}

export function stopTarget(value: RpcParams | undefined): PrivateRuntimeStopTarget | undefined {
  const params = objectParams(value, ["identity", "submissionId", "execution"]);
  const identity = params?.["identity"];
  const execution = params?.["execution"];
  if (
    !params ||
    !identifier(params["submissionId"]) ||
    !isHistoryIdentity(identity) ||
    !isRecord(execution) ||
    !exactKeys(execution, ["profileId", "runId", "generation", "configRevision"]) ||
    !identifier(execution["profileId"]) ||
    !identifier(execution["runId"]) ||
    !identifier(execution["generation"]) ||
    !identifier(execution["configRevision"])
  ) {
    return undefined;
  }
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    }),
    submissionId: params["submissionId"],
    execution: Object.freeze({
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    }),
  });
}

export function controlValue(value: unknown): ControlValue {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("runtime response is not JSON-compatible");
  return parseControlValue(new TextEncoder().encode(`${json}\n`));
}

export function response(
  call: Extract<RpcCallEnvelope, { kind: "request" }>,
  result: unknown,
): Uint8Array {
  try {
    return encodeRpcResponse(call.id, { result: controlValue(result) });
  } catch (error) {
    const fallback = compactSavedSidebar(result);
    if (fallback === result) throw error;
    try {
      return encodeRpcResponse(call.id, { result: controlValue(fallback) });
    } catch {
      /* The workspace itself is too large. */
    }
    return rpcError(call, -32010, "private runtime snapshot unavailable");
  }
}

function compactSavedSidebar(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const saved = value["savedSidebar"];
  if (isRecord(saved) && isRecord(saved["state"]))
    return {
      ...value,
      savedSidebar: {
        producer: saved["producer"],
        state: {
          profileId: saved["state"]["profileId"],
          status: "unavailable",
          reason: "projection-too-large",
        },
      },
    };
  if (isRecord(value["snapshot"])) {
    const snapshot = compactSavedSidebar(value["snapshot"]);
    if (snapshot !== value["snapshot"]) return { ...value, snapshot };
  }
  return value;
}

export function rpcError(
  call: Extract<RpcCallEnvelope, { kind: "request" }>,
  code: number,
  message: string,
): Uint8Array {
  return encodeRpcResponse(call.id, { error: { code, message } });
}

/** A notification for one window; `notify` with `ctx.fanout` sends one to all that may hear it. */
export const noticeFrame = (method: RuntimeEvent, params: unknown): Uint8Array =>
  encodeRpcNotification(method, controlValue(params) as ControlObject);

export function notify(
  sendFrame: (frame: Uint8Array) => boolean,
  method: RuntimeEvent,
  params: unknown,
): boolean {
  try {
    return sendFrame(noticeFrame(method, params));
  } catch (error) {
    const fallback = compactSavedSidebar(params);
    if (fallback === params) throw error;
    try {
      return sendFrame(noticeFrame(method, fallback));
    } catch {
      return false;
    }
  }
}

export function asJsonFrame(value: unknown): Uint8Array {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("runtime view is not JSON-compatible");
  return new TextEncoder().encode(`${json}\n`);
}

export function savedProjectionFrame(
  identity: EventHistoryIdentity,
  projection: EventProjection,
): Uint8Array {
  return asJsonFrame({
    kind: "snapshot",
    version: projection.version,
    identity,
    cursor: projection.cursor,
    state: {
      submissions: projection.submissions,
      completedStreams: projection.completedStreams,
      waitingApprovals: projection.waitingApprovals,
      runtime: projection.runtime,
    },
    recent: projection.recent,
  });
}

export function eventFrame(
  identity: EventHistoryIdentity,
  cursor: string,
  event: LifecycleEvent,
): Uint8Array {
  const envelope: EventEnvelope = {
    kind: "event",
    version: { major: 1, minor: 0 },
    identity,
    cursor,
    event,
  };
  return asJsonFrame(envelope);
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function isHistoryIdentity(value: unknown): value is EventHistoryIdentity {
  return (
    isRecord(value) &&
    exactKeys(value, ["runtimeId", "historyId", "sessionId"]) &&
    identifier(value["runtimeId"]) &&
    identifier(value["historyId"]) &&
    identifier(value["sessionId"])
  );
}

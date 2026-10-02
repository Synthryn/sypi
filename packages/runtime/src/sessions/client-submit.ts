import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcId,
  type RpcParams,
} from "../../../protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import type { RuntimeFileExecutionOwner, RuntimeFileExecutionResult } from "./file-execution.ts";

const METHOD = "client.session.submit";
const MAX_TEXT_LENGTH = 4_096;

export interface TrustedClientSubmitContext {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly profileDraftClientId?: string;
  readonly execution: ExecutionIdentity;
}

export interface ClientSubmitResult {
  readonly response?: Uint8Array;
  /** Kept out of the JSON-RPC projection so managed tools never cross the wire. */
  readonly admitted?: Extract<RuntimeFileExecutionResult, { readonly status: "admitted" }>;
}

interface ValidSubmission {
  readonly sequenceId: string;
  readonly payload: { readonly text: string };
}

type SubmissionParseResult =
  | { readonly status: "valid"; readonly submission: ValidSubmission }
  | { readonly status: "invalid" }
  | { readonly status: "stale" };

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function objectWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function copyContext(context: TrustedClientSubmitContext): TrustedClientSubmitContext {
  const { identity, execution } = context;
  if (
    !identifier(identity.runtimeId) ||
    !identifier(identity.historyId) ||
    !identifier(identity.sessionId) ||
    !identifier(context.clientId) ||
    (context.profileDraftClientId !== undefined && !identifier(context.profileDraftClientId)) ||
    !identifier(execution.profileId) ||
    !identifier(execution.runId) ||
    !identifier(execution.generation) ||
    !identifier(execution.configRevision)
  ) {
    throw new TypeError("trusted client submission context is invalid");
  }
  return Object.freeze({
    identity: Object.freeze({ ...identity }),
    clientId: context.clientId,
    ...(context.profileDraftClientId === undefined
      ? {}
      : { profileDraftClientId: context.profileDraftClientId }),
    execution: Object.freeze({ ...execution }),
  });
}

function parseSubmission(
  params: RpcParams | undefined,
  expected: ExecutionIdentity,
): SubmissionParseResult {
  if (!objectWithKeys(params, ["sequenceId", "payload", "execution"])) {
    return { status: "invalid" };
  }
  const sequenceId = params["sequenceId"];
  const payload = params["payload"];
  const execution = params["execution"];
  if (
    !identifier(sequenceId) ||
    !objectWithKeys(payload, ["text"]) ||
    typeof payload["text"] !== "string" ||
    payload["text"].length === 0 ||
    payload["text"].length > MAX_TEXT_LENGTH ||
    payload["text"].trim().length === 0 ||
    !objectWithKeys(execution, ["profileId", "runId", "generation", "configRevision"])
  ) {
    return { status: "invalid" };
  }
  if (
    execution["profileId"] !== expected.profileId ||
    execution["runId"] !== expected.runId ||
    execution["generation"] !== expected.generation ||
    execution["configRevision"] !== expected.configRevision
  ) {
    return { status: "stale" };
  }
  return { status: "valid", submission: { sequenceId, payload: { text: payload["text"] } } };
}

function errorResponse(id: RpcId, code: number, message: string): ClientSubmitResult {
  return {
    response: encodeRpcResponse(id, { error: { code, message } }),
  };
}

function statusResponse(id: RpcId, status: "admitted" | "conflict" | "reconciliation-required") {
  return {
    response: encodeRpcResponse(id, { result: { status } }),
  };
}

/** Bridges one client submission method; bootstrap values alone define admission identity. */
export function createClientSubmitHandler(input: {
  readonly runtime: RuntimeFileExecutionOwner;
  readonly trusted: TrustedClientSubmitContext;
}): (frame: Uint8Array) => Promise<ClientSubmitResult> {
  const trusted = copyContext(input.trusted);

  return async (frame) => {
    let request;
    try {
      request = parseRpcEnvelope(frame);
    } catch {
      return {};
    }
    if (request.kind !== "request") return {};
    if (request.method !== METHOD) return errorResponse(request.id, -32601, "method not found");

    const parsedSubmission = parseSubmission(request.params, trusted.execution);
    if (parsedSubmission.status === "invalid") {
      return errorResponse(request.id, -32602, "invalid submission");
    }
    if (parsedSubmission.status === "stale") return statusResponse(request.id, "conflict");
    const { submission } = parsedSubmission;

    const scope = {
      identity: trusted.identity,
      clientId: trusted.clientId,
      submissionId: submission.sequenceId,
    };
    let result: RuntimeFileExecutionResult;
    try {
      result = await input.runtime.submit(
        {
          scope,
          profileId: trusted.execution.profileId,
          message: submission.payload,
        },
        trusted.profileDraftClientId,
      );
    } catch {
      // Admission may have committed before an acknowledgment/setup failure; reconcile by key.
      return statusResponse(request.id, "reconciliation-required");
    }

    if (result.status === "admitted") {
      return {
        ...statusResponse(request.id, "admitted"),
        admitted: result,
      };
    }
    if (result.status === "reconciliation-required") {
      return statusResponse(request.id, "reconciliation-required");
    }
    return statusResponse(request.id, "conflict");
  };
}

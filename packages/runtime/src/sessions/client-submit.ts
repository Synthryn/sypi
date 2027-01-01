import type { SessionModel } from "./session-state.ts";
import { createHash } from "node:crypto";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { promptTooLong } from "../../../protocol/src/prompt-limit.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcId,
  type RpcParams,
} from "../../../protocol/src/rpc-envelope.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { isModelRole, type ModelRole } from "../profiles/model-roles.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import { parseAttachmentRefs, type AttachmentRef, type AttachmentResult } from "./attachments.ts";
import { imageBlock, parsePromptImages, type PromptImage } from "./image-parts.ts";
import { withContext } from "./user-context.ts";
import type {
  CapturedSubmissionConfiguration,
  RuntimeFileExecutionOwner,
  RuntimeFileExecutionResult,
} from "./file-execution.ts";

const METHOD = "client.session.submit";

export interface TrustedClientSubmitContext {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly profileDraftClientId?: string;
  readonly execution: ExecutionIdentity;
  readonly selectionRevision?: string;
  readonly selectionReferences?: Readonly<Record<string, string>>;
  readonly sessionModel?: SessionModel;
}

export interface ClientSubmitResult {
  readonly response?: Uint8Array;
  /** Kept out of the JSON-RPC projection so managed tools never cross the wire. */
  readonly admitted?: Extract<RuntimeFileExecutionResult, { readonly status: "admitted" }>;
}

interface ValidSubmission {
  readonly sequenceId: string;
  readonly payload: {
    readonly text: string;
    readonly admission?: "read-only" | "unattended";
    /** The model role this one prompt runs on (plan mode's `plan`); absent: the profile's own model. */
    readonly role?: ModelRole;
    readonly attachments?: readonly AttachmentRef[];
    readonly images?: readonly PromptImage[];
  };
  readonly selectionRevision: string;
}

/** The context blocks to attach to a prompt; `markSent` runs once the prompt was admitted. */
type SubmissionContext = AttachmentResult & { readonly markSent?: () => void };

/** Turns the prompt's file references into its context blocks, plus anything else the runtime owes it. */
type ResolveSubmissionContext = (
  attachments: readonly AttachmentRef[],
) => Promise<SubmissionContext>;

type SubmissionParseResult =
  | { readonly status: "valid"; readonly submission: ValidSubmission }
  | { readonly status: "invalid"; readonly reason?: string };

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function objectWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** Server-issued opaque token; clients must echo it, not a profile's revision. */
export function issueClientSelectionToken(context: TrustedClientSubmitContext): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        context.identity,
        context.execution,
        context.selectionRevision ?? null,
        Object.entries(context.selectionReferences ?? {}).toSorted(([a], [b]) =>
          a.localeCompare(b),
        ),
      ]),
    )
    .digest("base64url");
}

function copyContext(
  context: TrustedClientSubmitContext,
): TrustedClientSubmitContext & { readonly selectionRevision: string } {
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
    !identifier(execution.configRevision) ||
    (context.selectionRevision !== undefined && !identifier(context.selectionRevision)) ||
    (context.selectionReferences !== undefined &&
      Object.entries(context.selectionReferences).some(
        ([key, value]) => !identifier(key) || !identifier(value),
      ))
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
    ...(context.sessionModel === undefined
      ? {}
      : { sessionModel: Object.freeze({ ...context.sessionModel }) }),
    selectionRevision: issueClientSelectionToken(context),
    selectionReferences: Object.freeze({
      generation: execution.generation,
      configRevision: execution.configRevision,
      ...context.selectionReferences,
    }),
  });
}

function parseSubmission(params: RpcParams | undefined): SubmissionParseResult {
  if (!objectWithKeys(params, ["sequenceId", "payload", "selectionRevision"])) {
    return { status: "invalid" };
  }
  const sequenceId = params["sequenceId"];
  const payload = params["payload"];
  const selectionRevision = params["selectionRevision"];
  const attachments = isRecord(payload)
    ? parseAttachmentRefs(payload["attachments"] ?? [])
    : undefined;
  const images = isRecord(payload) ? parsePromptImages(payload["images"] ?? []) : undefined;
  if (images?.ok === false) return { status: "invalid", reason: images.reason };
  const text = isRecord(payload) ? payload["text"] : undefined;
  const tooLong = typeof text === "string" ? promptTooLong(text) : undefined;
  if (tooLong !== undefined) return { status: "invalid", reason: tooLong };
  if (
    !identifier(sequenceId) ||
    !identifier(selectionRevision) ||
    !isRecord(payload) ||
    !Object.keys(payload).every((key) =>
      ["text", "admission", "role", "attachments", "images"].includes(key),
    ) ||
    attachments === undefined ||
    images === undefined ||
    (Object.hasOwn(payload, "admission") &&
      payload["admission"] !== "read-only" &&
      payload["admission"] !== "unattended") ||
    (Object.hasOwn(payload, "role") && !isModelRole(payload["role"])) ||
    typeof payload["text"] !== "string" ||
    payload["text"].length === 0 ||
    payload["text"].trim().length === 0
  ) {
    return { status: "invalid" };
  }
  return {
    status: "valid",
    submission: {
      sequenceId,
      payload: {
        text: payload["text"],
        ...(payload["admission"] === "read-only" || payload["admission"] === "unattended"
          ? { admission: payload["admission"] }
          : {}),
        ...(isModelRole(payload["role"]) ? { role: payload["role"] } : {}),
        ...(attachments.length === 0 ? {} : { attachments }),
        ...(images.images.length === 0 ? {} : { images: images.images }),
      },
      selectionRevision,
    },
  };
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
  readonly captured?: CapturedSubmissionConfiguration;
  readonly resolveContext?: ResolveSubmissionContext;
  /** Whether the profile is no longer the one `trusted` was read from; asked right before admission reads it. */
  readonly profileChanged?: () => boolean;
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

    const parsedSubmission = parseSubmission(request.params);
    if (parsedSubmission.status === "invalid") {
      return errorResponse(request.id, -32602, parsedSubmission.reason ?? "invalid submission");
    }
    const { submission } = parsedSubmission;

    const scope = {
      identity: trusted.identity,
      clientId: trusted.clientId,
      submissionId: submission.sequenceId,
    };
    const attached = submission.payload.attachments ?? [];
    if (input.resolveContext === undefined && attached.length > 0)
      return errorResponse(request.id, -32602, "attachments are not accepted for this submission");
    const context: SubmissionContext = (await input.resolveContext?.(attached)) ?? {
      ok: true,
      blocks: [],
    };
    if (!context.ok) return errorResponse(request.id, -32602, context.reason);
    let result: RuntimeFileExecutionResult;
    try {
      result = await input.runtime.submit(
        {
          scope,
          profileId: trusted.execution.profileId,
          message: {
            text: withContext(submission.payload.text, [
              ...context.blocks,
              ...(submission.payload.images ?? []).map(imageBlock),
            ]),
          },
          selectionRevision: submission.selectionRevision,
          // No token is empty, so a changed profile refuses every message but a repeated one.
          currentSelectionRevision: input.profileChanged?.() ? "" : trusted.selectionRevision,
          ...(trusted.sessionModel === undefined ? {} : { sessionModel: trusted.sessionModel }),
          selectionReferences: {
            ...trusted.selectionReferences,
            ...(submission.payload.admission === undefined
              ? {}
              : { admissionCeiling: submission.payload.admission }),
            ...(submission.payload.role === undefined ? {} : { turnRole: submission.payload.role }),
          },
        },
        trusted.profileDraftClientId,
        input.captured,
      );
    } catch {
      // Admission may have committed before an acknowledgment/setup failure; reconcile by key.
      return statusResponse(request.id, "reconciliation-required");
    }

    const admitted = (sequence: string, state: string) =>
      encodeRpcResponse(request.id, {
        result: {
          status: "admitted",
          receipt: {
            scope: {
              identity: { ...scope.identity },
              clientId: scope.clientId,
              submissionId: scope.submissionId,
            },
            admissionSequence: sequence,
            state,
          },
        },
      });
    if (result.status === "admitted") {
      context.markSent?.();
      const { sequence, receipt } = result.admission;
      return { response: admitted(sequence, receipt.queue?.state ?? "running"), admitted: result };
    }
    if (result.status === "finished") return { response: admitted(result.sequence, result.state) };
    if (result.status === "reconciliation-required") {
      return statusResponse(request.id, "reconciliation-required");
    }
    return statusResponse(request.id, "conflict");
  };
}

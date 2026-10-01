import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import {
  runAdmittedResponsesFileLoop,
  type AdmittedResponsesFileTurnResult,
} from "../agent/file-turn.ts";
import type { ResponsesSelection } from "../providers/responses.ts";
import type { ClientSubmitResult } from "./client-submit.ts";
import type { Journal } from "../storage/journal.ts";

interface ClientTurnDisplayIdentity {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly submissionId: string;
  readonly profileId: string;
  readonly sequence: string;
}

export type ClientTurnDisplayResult =
  | (ClientTurnDisplayIdentity & { readonly status: "completed"; readonly text: string })
  | (ClientTurnDisplayIdentity & {
      readonly status: Exclude<AdmittedResponsesFileTurnResult["status"], "completed">;
    });

export interface ClientAdmissionUncertainAcknowledgment {
  readonly status: "reconciliation-required";
  readonly sequenceId: string;
}

type ClientSubmitter = (frame: Uint8Array) => Promise<ClientSubmitResult>;

// Duplicate peers share the admitted object, so its display result is published only once.
const publishedTurns = new WeakSet<object>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requestSequenceId(params: unknown): string | undefined {
  if (!isRecord(params)) return undefined;
  const sequenceId = params["sequenceId"];
  return typeof sequenceId === "string" &&
    sequenceId.length > 0 &&
    sequenceId.length <= 256 &&
    !sequenceId.includes("\0")
    ? sequenceId
    : undefined;
}

/** Binds client submit frames to an already-trusted runtime handler and provider selection. */
export function createRuntimeClientPeer(input: {
  readonly submit: ClientSubmitter;
  readonly selection: ResponsesSelection;
  readonly journal: Journal;
  readonly maxModelRequests: number;
  readonly publish: (result: ClientTurnDisplayResult) => boolean;
  readonly fetcher?: typeof fetch;
}): {
  readonly sendFrame: (frame: Uint8Array) => Promise<void | ClientAdmissionUncertainAcknowledgment>;
  dispose(): void;
} {
  const submit = input.submit;
  const journal = input.journal;
  const selection = Object.freeze({ ...input.selection });
  const maxModelRequests = input.maxModelRequests;
  if (!Number.isSafeInteger(maxModelRequests) || maxModelRequests < 1) {
    throw new TypeError("maximum model requests must be a positive safe integer");
  }
  const publish = input.publish;
  const fetcher = input.fetcher;
  let disposed = false;

  const sendFrame = async (
    frame: Uint8Array,
  ): Promise<void | ClientAdmissionUncertainAcknowledgment> => {
    if (disposed) throw new Error("runtime client peer is disposed");
    const request = parseRpcEnvelope(frame);
    if (request.kind !== "request" || request.method !== "client.session.submit") {
      throw new Error("runtime client peer accepts only session submissions");
    }

    const submission = await submit(frame);
    if (!submission.response) throw new Error("runtime rejected client submission");
    const response = parseRpcEnvelope(submission.response);
    if (
      response.kind !== "response" ||
      response.id !== request.id ||
      "error" in response ||
      !isRecord(response.result)
    ) {
      throw new Error("runtime did not admit client submission");
    }

    const status = response.result["status"];
    if (status === "reconciliation-required" && !submission.admitted) {
      const sequenceId = requestSequenceId(request.params);
      if (!sequenceId) throw new Error("runtime reconciliation omitted a valid submission key");
      return Object.freeze({ status, sequenceId });
    }
    if (status !== "admitted" || !submission.admitted) {
      throw new Error("runtime did not admit client submission");
    }

    const admitted = submission.admitted;
    let outcome:
      | { readonly status: "completed"; readonly text: string }
      | { readonly status: Exclude<AdmittedResponsesFileTurnResult["status"], "completed"> };
    try {
      const turn = await runAdmittedResponsesFileLoop({
        admitted,
        selection,
        journal,
        maxModelRequests,
        ...(fetcher === undefined ? {} : { fetcher }),
      });
      outcome =
        turn.status === "completed"
          ? { status: "completed", text: turn.text }
          : { status: turn.status };
    } catch {
      outcome = { status: "reconciliation-required" };
    }
    if (disposed || publishedTurns.has(admitted.admission)) return;

    const { scope } = admitted.admission;
    const displayResult: ClientTurnDisplayResult = Object.freeze({
      identity: Object.freeze({ ...scope.identity }),
      clientId: scope.clientId,
      submissionId: scope.submissionId,
      profileId: admitted.admission.profileId,
      sequence: admitted.admission.sequence,
      ...outcome,
    });
    try {
      if (publish(displayResult)) publishedTurns.add(admitted.admission);
    } catch {
      // Runtime admission already succeeded; display failure must not invite resubmission.
    }
  };

  return {
    sendFrame,
    dispose(): void {
      disposed = true;
    },
  };
}

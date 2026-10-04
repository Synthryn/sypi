import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import {
  runAdmittedResponsesFileLoop,
  type AdmittedResponsesFileTurnResult,
} from "../agent/file-turn.ts";
import { runAdmittedMessagesFileLoop } from "../agent/messages-file-turn.ts";
import { runAdmittedGenerateContentFileLoop } from "../agent/generate-content-file-turn.ts";
import {
  captureFileToolDescriptions,
  type FileToolDescriptions,
} from "../context/tool-descriptions.ts";
import {
  appendAdmittedUserMessage,
  ProviderRequestContextError,
} from "../context/request-context.ts";
import type { ResponsesSelection } from "../providers/responses.ts";
import type { MessagesSelection } from "../providers/messages.ts";
import type { GenerateContentSelection } from "../providers/generate-content.ts";
import type { ClientSubmitResult } from "./client-submit.ts";
import type { OpenJournal } from "../storage/journal.ts";
import type { ManagedFileExecution } from "../tools/managed-files.ts";

interface ClientTurnDisplayIdentity {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly submissionId: string;
  readonly profileId: string;
  readonly sequence: string;
}

export type ClientTurnDisplayResult =
  | (ClientTurnDisplayIdentity & { readonly status: "completed"; readonly text: string })
  | (ClientTurnDisplayIdentity & { readonly status: "stopped" })
  | (ClientTurnDisplayIdentity & { readonly status: "context-unavailable" })
  | (ClientTurnDisplayIdentity & {
      readonly status: Exclude<AdmittedResponsesFileTurnResult["status"], "completed">;
    });

export type ClientTurnProgress = ClientTurnDisplayIdentity & {
  readonly actualExecution: ManagedFileExecution;
  readonly status: "progress";
  readonly text: string;
};

export interface ClientAdmissionUncertainAcknowledgment {
  readonly status: "reconciliation-required";
  readonly sequenceId: string;
}

type ClientSubmitter = (frame: Uint8Array) => Promise<ClientSubmitResult>;

type ClientTurnProvider =
  | { readonly provider?: "responses"; readonly selection: ResponsesSelection }
  | {
      readonly provider: "messages";
      readonly selection: MessagesSelection;
      readonly maxOutputTokens: number;
    }
  | {
      readonly provider: "generate-content";
      readonly selection: GenerateContentSelection;
      readonly maxOutputTokens: number;
    };

// A terminal display is attempted once per admitted object, even if its callback fails.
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
export function createRuntimeClientPeer(
  input: {
    readonly submit: ClientSubmitter;
    readonly journal: OpenJournal;
    readonly maxModelRequests: number;
    readonly publish: (result: ClientTurnDisplayResult) => boolean;
    readonly publishProgress?: (progress: ClientTurnProgress) => boolean;
    readonly fetcher?: typeof fetch;
    readonly toolDescriptions?: FileToolDescriptions;
    readonly signal?: AbortSignal;
  } & ClientTurnProvider,
): {
  readonly sendFrame: (frame: Uint8Array) => Promise<void | ClientAdmissionUncertainAcknowledgment>;
  dispose(): void;
} {
  const submit = input.submit;
  const journal = input.journal;
  const provider = input.provider ?? "responses";
  const selection = Object.freeze({ ...input.selection });
  const toolDescriptions = captureFileToolDescriptions(input.toolDescriptions, selection.apiKey);
  const maxModelRequests = input.maxModelRequests;
  const maxOutputTokens =
    input.provider === "messages" || input.provider === "generate-content"
      ? input.maxOutputTokens
      : undefined;
  if (provider !== "responses" && provider !== "messages" && provider !== "generate-content") {
    throw new TypeError("runtime client peer provider is unsupported");
  }
  if (!Number.isSafeInteger(maxModelRequests) || maxModelRequests < 1) {
    throw new TypeError("maximum model requests must be a positive safe integer");
  }
  if (
    (provider === "messages" || provider === "generate-content") &&
    (maxOutputTokens === undefined || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)
  ) {
    throw new TypeError("maximum output tokens must be a positive safe integer");
  }
  const publish = input.publish;
  const publishProgress = input.publishProgress;
  const fetcher = input.fetcher;
  const signal = input.signal;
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
    const { scope } = admitted.admission;
    const displayIdentity = Object.freeze({
      identity: Object.freeze({ ...scope.identity }),
      clientId: scope.clientId,
      submissionId: scope.submissionId,
      profileId: admitted.admission.profileId,
      sequence: admitted.admission.sequence,
    });
    const actualExecution = Object.freeze({ ...admitted.execution });
    const onProgress = (text: string): void => {
      if (disposed || publishedTurns.has(admitted.admission) || !publishProgress) return;
      try {
        publishProgress(
          Object.freeze({ ...displayIdentity, actualExecution, status: "progress", text }),
        );
      } catch {
        // Presentation failure does not change or replay admitted provider work.
      }
    };
    let outcome:
      | { readonly status: "completed"; readonly text: string }
      | { readonly status: "stopped" }
      | { readonly status: "context-unavailable" }
      | { readonly status: Exclude<AdmittedResponsesFileTurnResult["status"], "completed"> };
    try {
      await appendAdmittedUserMessage(journal, admitted);
      if (provider === "messages") {
        if (maxOutputTokens === undefined) {
          throw new TypeError("Messages peer requires a maximum output token count");
        }
        const turn = await runAdmittedMessagesFileLoop({
          admitted,
          selection,
          journal,
          maxModelRequests,
          maxOutputTokens,
          toolDescriptions,
          onProgress,
          ...(fetcher === undefined ? {} : { fetcher }),
          ...(signal === undefined ? {} : { signal }),
        });
        outcome = signal?.aborted
          ? { status: "stopped" }
          : turn.status === "completed"
            ? { status: "completed", text: turn.text }
            : { status: turn.status };
      } else {
        if (provider === "generate-content") {
          if (maxOutputTokens === undefined) {
            throw new TypeError("GenerateContent peer requires a maximum output token count");
          }
          const turn = await runAdmittedGenerateContentFileLoop({
            admitted,
            selection,
            journal,
            maxModelRequests,
            maxOutputTokens,
            toolDescriptions,
            onProgress,
            ...(fetcher === undefined ? {} : { fetcher }),
            ...(signal === undefined ? {} : { signal }),
          });
          outcome = signal?.aborted
            ? { status: "stopped" }
            : turn.status === "completed"
              ? { status: "completed", text: turn.text }
              : { status: turn.status };
        } else {
          const turn = await runAdmittedResponsesFileLoop({
            admitted,
            selection,
            journal,
            maxModelRequests,
            toolDescriptions,
            onProgress,
            ...(fetcher === undefined ? {} : { fetcher }),
            ...(signal === undefined ? {} : { signal }),
          });
          outcome = signal?.aborted
            ? { status: "stopped" }
            : turn.status === "completed"
              ? { status: "completed", text: turn.text }
              : { status: turn.status };
        }
      }
    } catch (error) {
      outcome =
        error instanceof ProviderRequestContextError
          ? { status: "context-unavailable" }
          : signal?.aborted
            ? { status: "stopped" }
            : { status: "reconciliation-required" };
    }
    if (disposed || publishedTurns.has(admitted.admission)) return;

    const displayResult: ClientTurnDisplayResult = Object.freeze({
      ...displayIdentity,
      ...outcome,
    });
    publishedTurns.add(admitted.admission);
    try {
      publish(displayResult);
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

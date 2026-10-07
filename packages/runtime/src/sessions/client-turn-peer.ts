import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { AdmittedResponsesFileTurnResult } from "../agent/file-turn.ts";
import type { CommandToolExecutor } from "../agent/file-turn-core.ts";
import {
  captureFileToolDescriptions,
  type FileToolDescriptions,
} from "../context/tool-descriptions.ts";
import {
  appendAdmittedUserMessage,
  ProviderRequestContextError,
} from "../context/request-context.ts";
import {
  captureMetaResponsesOptions,
  type ResponsesResult,
  type ResponsesSelection,
} from "../providers/responses.ts";
import type { MessagesResult, MessagesSelection } from "../providers/messages.ts";
import type {
  BedrockConverseResult,
  BedrockConverseSelection,
} from "../providers/bedrock-converse.ts";
import type {
  GenerateContentResult,
  GenerateContentSelection,
} from "../providers/generate-content.ts";
import {
  captureChatCompletionsOptions,
  type ChatCompletionsOptions,
  type ChatCompletionsSelection,
} from "../providers/chat-completions-request.ts";
import type { ChatCompletionsResult } from "../providers/chat-completions.ts";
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

export type ClientTurnUsageCall =
  | {
      readonly request: number;
      readonly provider: "responses";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedInputTokens: number | null;
      readonly reasoningOutputTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "messages";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly cacheCreationInputTokens: number | null;
      readonly cacheReadInputTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "generate-content";
      readonly promptTokens: number | null;
      readonly candidateTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedContentTokens: number | null;
      readonly thoughtTokens: number | null;
      readonly toolUsePromptTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "bedrock-converse";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly totalTokens: number | null;
      readonly cacheReadInputTokens: number | null;
      readonly cacheWriteInputTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "chat-completions";
      readonly promptTokens: number | null;
      readonly completionTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedPromptTokens: number | null;
      readonly reasoningTokens: number | null;
      readonly cacheWritePromptTokens?: number | null;
    };

export interface ClientTurnUsage {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: ManagedFileExecution;
  readonly calls: readonly ClientTurnUsageCall[];
}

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
    }
  | {
      readonly provider: "bedrock-converse";
      readonly selection: BedrockConverseSelection;
      readonly maxOutputTokens: number;
    }
  | ({
      readonly provider: "chat-completions";
      readonly selection: ChatCompletionsSelection;
    } & ChatCompletionsOptions);

// A terminal display is attempted once per admitted object, even if its callback fails.
const publishedTurns = new WeakSet<object>();
const publishedUsage = new WeakSet<object>();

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

function reportedCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function reportedField(usage: unknown, field: string): number | null {
  return isRecord(usage) ? reportedCount(usage[field]) : null;
}

function reportedNestedField(usage: unknown, objectField: string, field: string): number | null {
  return isRecord(usage) && isRecord(usage[objectField])
    ? reportedCount(usage[objectField][field])
    : null;
}

function responsesUsageCalls(results: readonly ResponsesResult[]): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "responses" as const,
        inputTokens: reportedField(usage, "input_tokens"),
        outputTokens: reportedField(usage, "output_tokens"),
        totalTokens: reportedField(usage, "total_tokens"),
        cachedInputTokens: reportedNestedField(usage, "input_tokens_details", "cached_tokens"),
        reasoningOutputTokens: reportedNestedField(
          usage,
          "output_tokens_details",
          "reasoning_tokens",
        ),
      }),
    ),
  );
}

function messagesUsageCalls(results: readonly MessagesResult[]): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "messages" as const,
        inputTokens: reportedField(usage, "input_tokens"),
        outputTokens: reportedField(usage, "output_tokens"),
        cacheCreationInputTokens: reportedField(usage, "cache_creation_input_tokens"),
        cacheReadInputTokens: reportedField(usage, "cache_read_input_tokens"),
      }),
    ),
  );
}

function generateContentUsageCalls(
  results: readonly GenerateContentResult[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usageMetadata }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "generate-content" as const,
        promptTokens: reportedField(usageMetadata, "promptTokenCount"),
        candidateTokens: reportedField(usageMetadata, "candidatesTokenCount"),
        totalTokens: reportedField(usageMetadata, "totalTokenCount"),
        cachedContentTokens: reportedField(usageMetadata, "cachedContentTokenCount"),
        thoughtTokens: reportedField(usageMetadata, "thoughtsTokenCount"),
        toolUsePromptTokens: reportedField(usageMetadata, "toolUsePromptTokenCount"),
      }),
    ),
  );
}

function bedrockConverseUsageCalls(
  results: readonly BedrockConverseResult[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "bedrock-converse" as const,
        inputTokens: reportedField(usage, "inputTokens"),
        outputTokens: reportedField(usage, "outputTokens"),
        totalTokens: reportedField(usage, "totalTokens"),
        cacheReadInputTokens: reportedField(usage, "cacheReadInputTokens"),
        cacheWriteInputTokens: reportedField(usage, "cacheWriteInputTokens"),
      }),
    ),
  );
}

function chatCompletionsUsageCalls(
  results: readonly ChatCompletionsResult[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "chat-completions" as const,
        promptTokens: reportedField(usage, "prompt_tokens"),
        completionTokens: reportedField(usage, "completion_tokens"),
        totalTokens: reportedField(usage, "total_tokens"),
        cachedPromptTokens:
          isRecord(usage) &&
          isRecord(usage["prompt_tokens_details"]) &&
          Object.hasOwn(usage["prompt_tokens_details"], "cached_tokens")
            ? reportedNestedField(usage, "prompt_tokens_details", "cached_tokens")
            : reportedField(usage, "cached_tokens"),
        ...(isRecord(usage) &&
        isRecord(usage["prompt_tokens_details"]) &&
        Object.hasOwn(usage["prompt_tokens_details"], "cache_write_tokens")
          ? {
              cacheWritePromptTokens: reportedNestedField(
                usage,
                "prompt_tokens_details",
                "cache_write_tokens",
              ),
            }
          : {}),
        reasoningTokens: reportedNestedField(
          usage,
          "completion_tokens_details",
          "reasoning_tokens",
        ),
      }),
    ),
  );
}

/** Binds client submit frames to an already-trusted runtime handler and provider selection. */
export function createRuntimeClientPeer(
  input: {
    readonly submit: ClientSubmitter;
    readonly journal: OpenJournal;
    readonly maxModelRequests: number;
    readonly publish: (result: ClientTurnDisplayResult) => boolean;
    readonly publishProgress?: (progress: ClientTurnProgress) => boolean;
    readonly publishUsage?: (usage: ClientTurnUsage) => boolean;
    readonly fetcher?: typeof fetch;
    readonly toolDescriptions?: FileToolDescriptions;
    readonly commandExecutor?: CommandToolExecutor;
    readonly signal?: AbortSignal;
  } & ClientTurnProvider,
): {
  readonly sendFrame: (frame: Uint8Array) => Promise<void | ClientAdmissionUncertainAcknowledgment>;
  dispose(): void;
} {
  const submit = input.submit;
  const journal = input.journal;
  const provider = input.provider ?? "responses";
  const rawMetaOptions =
    provider === "responses" ? (input.selection as ResponsesSelection).metaOptions : undefined;
  const metaOptions = captureMetaResponsesOptions(rawMetaOptions);
  if (rawMetaOptions !== undefined && (input.selection as ResponsesSelection).service !== "meta") {
    throw new TypeError("Meta Responses options require the Meta service");
  }
  const selection = Object.freeze({
    ...input.selection,
    ...(metaOptions === undefined ? {} : { metaOptions }),
  });
  const chatCompletionsOptions =
    input.provider === "chat-completions"
      ? captureChatCompletionsOptions(
          {
            ...(input.service === undefined ? {} : { service: input.service }),
            ...(input.local === undefined ? {} : { local: input.local }),
            ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
            ...(input.cerebras === undefined ? {} : { cerebras: input.cerebras }),
            ...(input.groq === undefined ? {} : { groq: input.groq }),
            ...(input.fireworks === undefined ? {} : { fireworks: input.fireworks }),
            ...(input.openrouter === undefined ? {} : { openrouter: input.openrouter }),
            ...(input.venice === undefined ? {} : { venice: input.venice }),
            ...(input.coreweave === undefined ? {} : { coreweave: input.coreweave }),
            ...(input.novita === undefined ? {} : { novita: input.novita }),
            ...(input.moonshot === undefined ? {} : { moonshot: input.moonshot }),
          },
          selection.model,
        )
      : undefined;
  const toolDescriptions = captureFileToolDescriptions(
    input.toolDescriptions,
    chatCompletionsOptions?.service === "local" && selection.apiKey === ""
      ? "\0"
      : selection.apiKey,
  );
  const commandExecutor = input.commandExecutor;
  const maxModelRequests = input.maxModelRequests;
  const maxOutputTokens =
    input.provider === "messages" ||
    input.provider === "generate-content" ||
    input.provider === "bedrock-converse"
      ? input.maxOutputTokens
      : undefined;
  if (
    provider !== "responses" &&
    provider !== "messages" &&
    provider !== "generate-content" &&
    provider !== "bedrock-converse" &&
    provider !== "chat-completions"
  ) {
    throw new TypeError("runtime client peer provider is unsupported");
  }
  if (!Number.isSafeInteger(maxModelRequests) || maxModelRequests < 1) {
    throw new TypeError("maximum model requests must be a positive safe integer");
  }
  if (
    (provider === "messages" ||
      provider === "generate-content" ||
      provider === "bedrock-converse") &&
    (maxOutputTokens === undefined || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)
  ) {
    throw new TypeError("maximum output tokens must be a positive safe integer");
  }
  const publish = input.publish;
  const publishProgress = input.publishProgress;
  const publishUsage = input.publishUsage;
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
    const reportUsage = (calls: readonly ClientTurnUsageCall[]): void => {
      if (!publishUsage || calls.length === 0 || disposed || publishedUsage.has(admitted.admission))
        return;
      publishedUsage.add(admitted.admission);
      try {
        publishUsage(
          Object.freeze({
            identity: displayIdentity.identity,
            submissionId: displayIdentity.submissionId,
            execution: actualExecution,
            calls,
          }),
        );
      } catch {
        // Usage is a transient display projection; publication cannot replay provider work.
      }
    };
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
      if (provider === "chat-completions") {
        const { runAdmittedChatCompletionsFileLoop } =
          await import("../agent/chat-completions-file-turn.ts");
        const turn = await runAdmittedChatCompletionsFileLoop({
          admitted,
          selection,
          ...(chatCompletionsOptions === undefined
            ? {}
            : {
                service: chatCompletionsOptions.service,
                ...(chatCompletionsOptions.service === "deepseek"
                  ? { thinking: chatCompletionsOptions.thinking }
                  : {}),
                ...(chatCompletionsOptions.service === "local"
                  ? { local: chatCompletionsOptions.local }
                  : {}),
                ...(chatCompletionsOptions.service === "cerebras"
                  ? { cerebras: chatCompletionsOptions.cerebras }
                  : {}),
                ...(chatCompletionsOptions.service === "groq"
                  ? { groq: chatCompletionsOptions.groq }
                  : {}),
                ...(chatCompletionsOptions.service === "fireworks"
                  ? { fireworks: chatCompletionsOptions.fireworks }
                  : {}),
                ...(chatCompletionsOptions.service === "openrouter"
                  ? { openrouter: chatCompletionsOptions.openrouter }
                  : {}),
                ...(chatCompletionsOptions.service === "venice"
                  ? { venice: chatCompletionsOptions.venice }
                  : {}),
                ...(chatCompletionsOptions.service === "coreweave"
                  ? { coreweave: chatCompletionsOptions.coreweave }
                  : {}),
                ...(chatCompletionsOptions.service === "novita"
                  ? { novita: chatCompletionsOptions.novita }
                  : {}),
                ...(chatCompletionsOptions.service === "moonshot"
                  ? { moonshot: chatCompletionsOptions.moonshot }
                  : {}),
              }),
          journal,
          maxModelRequests,
          toolDescriptions,
          ...(commandExecutor === undefined ? {} : { commandExecutor }),
          onProgress,
          ...(fetcher === undefined ? {} : { fetcher }),
          ...(signal === undefined ? {} : { signal }),
        });
        reportUsage(chatCompletionsUsageCalls(turn.responses));
        outcome = signal?.aborted
          ? { status: "stopped" }
          : turn.status === "completed"
            ? { status: "completed", text: turn.text }
            : { status: turn.status };
      } else if (provider === "messages") {
        if (maxOutputTokens === undefined) {
          throw new TypeError("Messages peer requires a maximum output token count");
        }
        const { runAdmittedMessagesFileLoop } = await import("../agent/messages-file-turn.ts");
        const turn = await runAdmittedMessagesFileLoop({
          admitted,
          selection,
          journal,
          maxModelRequests,
          maxOutputTokens,
          toolDescriptions,
          ...(commandExecutor === undefined ? {} : { commandExecutor }),
          onProgress,
          ...(fetcher === undefined ? {} : { fetcher }),
          ...(signal === undefined ? {} : { signal }),
        });
        reportUsage(messagesUsageCalls(turn.messages));
        outcome = signal?.aborted
          ? { status: "stopped" }
          : turn.status === "completed"
            ? { status: "completed", text: turn.text }
            : { status: turn.status };
      } else if (provider === "bedrock-converse") {
        if (maxOutputTokens === undefined) {
          throw new TypeError("Bedrock Converse peer requires a maximum output token count");
        }
        const { runAdmittedBedrockConverseFileLoop } =
          await import("../agent/bedrock-file-turn.ts");
        const turn = await runAdmittedBedrockConverseFileLoop({
          admitted,
          selection: selection as BedrockConverseSelection,
          journal,
          maxModelRequests,
          maxOutputTokens,
          toolDescriptions,
          ...(commandExecutor === undefined ? {} : { commandExecutor }),
          onProgress,
          ...(fetcher === undefined ? {} : { fetcher }),
          ...(signal === undefined ? {} : { signal }),
        });
        reportUsage(bedrockConverseUsageCalls(turn.responses));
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
          const { runAdmittedGenerateContentFileLoop } =
            await import("../agent/generate-content-file-turn.ts");
          const turn = await runAdmittedGenerateContentFileLoop({
            admitted,
            selection,
            journal,
            maxModelRequests,
            maxOutputTokens,
            toolDescriptions,
            ...(commandExecutor === undefined ? {} : { commandExecutor }),
            onProgress,
            ...(fetcher === undefined ? {} : { fetcher }),
            ...(signal === undefined ? {} : { signal }),
          });
          reportUsage(generateContentUsageCalls(turn.responses));
          outcome = signal?.aborted
            ? { status: "stopped" }
            : turn.status === "completed"
              ? { status: "completed", text: turn.text }
              : { status: turn.status };
        } else {
          const { runAdmittedResponsesFileLoop } = await import("../agent/file-turn.ts");
          const turn = await runAdmittedResponsesFileLoop({
            admitted,
            selection,
            journal,
            maxModelRequests,
            toolDescriptions,
            ...(commandExecutor === undefined ? {} : { commandExecutor }),
            onProgress,
            ...(fetcher === undefined ? {} : { fetcher }),
            ...(signal === undefined ? {} : { signal }),
          });
          reportUsage(responsesUsageCalls(turn.responses));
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

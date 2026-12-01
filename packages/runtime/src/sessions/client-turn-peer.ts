import { appendAdmittedUserMessage } from "../context/request-conversation.ts";
import { ProviderRequestContextError } from "../context/request-records.ts";
import type { PluginCommandDispatcher } from "../plugins/dispatch.ts";
import { runPluginTurn } from "../agent/plugin-turn.ts";
import type { RecordContributors } from "../usage/contributors.ts";
import {
  responsesUsageCalls,
  messagesUsageCalls,
  generateContentUsageCalls,
  bedrockConverseUsageCalls,
  chatCompletionsUsageCalls,
  type ClientTurnUsageCall,
  type RecordUsage,
} from "../usage/reported.ts";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { AdmittedResponsesFileTurnResult } from "../agent/file-turn.ts";
import { captureSelectedModelTools, type SelectedModelTool } from "../agent/file-turn-core.ts";
import { type CommandToolExecutor } from "../agent/file-tool-prepare.ts";
import {
  captureFileToolDescriptions,
  type FileToolDescriptions,
} from "../context/tool-descriptions.ts";

import {
  captureMetaResponsesOptions,
  type ResponsesSelection,
} from "../providers/_dialects/responses.ts";
import type { MessagesSelection } from "../providers/_dialects/messages.ts";
import type { BedrockConverseSelection } from "../providers/amazon-bedrock/converse.ts";
import type { GenerateContentSelection } from "../providers/_dialects/generate-content.ts";
import type { AgentAccess, AgentSelection } from "../providers/antigravity/agent.ts";
import type { AcpFailure } from "../agent/acp-turn.ts";
import {
  type ChatCompletionsOptions,
  type ChatCompletionsSelection,
} from "../providers/_dialects/chat-completions-request.ts";
import { captureChatCompletionsOptions } from "../providers/_dialects/chat-completions-options.ts";
import type { ClientSubmitResult } from "./client-submit.ts";
import type { JournalScope, OpenJournal } from "../storage/journal.ts";
import type { ManagedFileExecution } from "../tools/managed-files/types.ts";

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

type TurnOutcome =
  | { readonly status: "completed"; readonly text: string }
  | { readonly status: "stopped" }
  | { readonly status: "context-unavailable" }
  | { readonly status: Exclude<AdmittedResponsesFileTurnResult["status"], "completed"> };

// Only a loop that closed its submission reports stopped; an abort that left an effect open
// still needs reconciliation.
function turnOutcome(
  turn:
    | { readonly status: "completed"; readonly text: string }
    | { readonly status: Exclude<TurnOutcome["status"], "completed">; readonly closed?: true },
  signal: AbortSignal | undefined,
): TurnOutcome {
  if (turn.status === "completed") return { status: "completed", text: turn.text };
  if (turn.status === "stopped") return { status: "stopped" };
  if (signal?.aborted) return { status: "reconciliation-required" };
  if (turn.status === "reconciliation-required" && turn.closed)
    return { status: "provider-failed" };
  return { status: turn.status };
}

export type ClientTurnProgress = ClientTurnDisplayIdentity & {
  readonly actualExecution: ManagedFileExecution;
  readonly status: "progress";
  readonly text: string;
};

export type { ClientTurnUsageCall } from "../usage/reported.ts";
export interface ClientTurnUsage {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: ManagedFileExecution;
  readonly calls: readonly ClientTurnUsageCall[];
}

interface ClientAdmissionUncertainAcknowledgment {
  readonly status: "reconciliation-required";
  readonly sequenceId: string;
}

type ClientSubmitter = (frame: Uint8Array) => Promise<ClientSubmitResult>;
type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

type ClientTurnProvider =
  | { readonly provider?: "responses"; readonly selection: ResponsesSelection }
  | {
      readonly provider: "acp";
      readonly selection: AgentSelection;
      readonly agent: AgentAccess;
    }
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

// Replayed peers observe owned work without replacing its admitted tool selection.
const admittedMcpSelections = new WeakMap<
  object,
  | { readonly status: "selected"; readonly tools: readonly SelectedModelTool[] }
  | { readonly status: "refused" }
>();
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

/** Binds client submit frames to an already-trusted runtime handler and provider selection. */
export function createRuntimeClientPeer(
  input: {
    readonly submit?: ClientSubmitter;
    readonly journal: OpenJournal;
    readonly recordUsage?: RecordUsage;
    readonly recordContributors?: RecordContributors;
    readonly maxModelRequests: number;
    readonly publish: (result: ClientTurnDisplayResult) => boolean;
    readonly publishProgress?: (progress: ClientTurnProgress) => boolean;
    readonly publishUsage?: (usage: ClientTurnUsage) => boolean;
    readonly fetcher?: typeof fetch;
    readonly toolDescriptions?: FileToolDescriptions;
    readonly commandExecutor?: CommandToolExecutor;
    readonly pluginDispatcher?: PluginCommandDispatcher;
    readonly selectMcpTools?: (context: {
      readonly execution: ManagedFileExecution;
      readonly scope: JournalScope;
    }) => readonly SelectedModelTool[];
    readonly signal?: AbortSignal;
    /** Where a provider's own agent works; required for the `acp` provider. */
    readonly workspaceDirectory?: string;
    /** Says why a turn of a provider's own agent could not run. */
    readonly reportFailure?: (failure: AcpFailure, detail: string) => void;
  } & ClientTurnProvider,
): {
  readonly sendFrame: (frame: Uint8Array) => Promise<void | ClientAdmissionUncertainAcknowledgment>;
  readonly runAdmitted: (admitted: AdmittedSubmission) => Promise<void>;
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
  const selectMcpTools = input.selectMcpTools;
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
    provider !== "chat-completions" &&
    provider !== "acp"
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
  let disposed = false;

  const sendFrame = async (
    frame: Uint8Array,
  ): Promise<void | ClientAdmissionUncertainAcknowledgment> => {
    if (disposed) throw new Error("runtime client peer is disposed");
    const request = parseRpcEnvelope(frame);
    if (request.kind !== "request" || request.method !== "client.session.submit") {
      throw new Error("runtime client peer accepts only session submissions");
    }

    if (!submit) throw new Error("runtime peer has no wire admission handler");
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

    return runAdmitted(submission.admitted);
  };

  const runAdmitted = async (admitted: AdmittedSubmission): Promise<void> => {
    if (disposed) throw new Error("runtime client peer is disposed");
    const retainedSignal = input.pluginDispatcher?.customizationSignal(admitted.execution.runId);
    const signal = retainedSignal
      ? input.signal
        ? AbortSignal.any([input.signal, retainedSignal])
        : retainedSignal
      : input.signal;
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
    let outcome: TurnOutcome;
    try {
      let mcpSelection = admittedMcpSelections.get(admitted.admission);
      if (!mcpSelection) {
        // Keep a thrown or malformed selector terminal for this admission too.
        admittedMcpSelections.set(admitted.admission, Object.freeze({ status: "refused" }));
        let tools: readonly SelectedModelTool[] = Object.freeze([]);
        if (selectMcpTools) {
          const selectedMcpTools = selectMcpTools(
            Object.freeze({
              execution: actualExecution,
              scope: Object.freeze({ ...scope, identity: Object.freeze({ ...scope.identity }) }),
            }),
          );
          if (!Array.isArray(selectedMcpTools))
            throw new TypeError("MCP selection must be an array");
          tools = captureSelectedModelTools(selectedMcpTools, [], [selection.apiKey]);
        }
        mcpSelection = Object.freeze({ status: "selected", tools });
        admittedMcpSelections.set(admitted.admission, mcpSelection);
      }
      if (mcpSelection.status === "refused")
        throw new TypeError("Admitted MCP selection was refused");
      const mcpTools = mcpSelection.tools;
      await appendAdmittedUserMessage(journal, admitted);
      if (provider === "acp") {
        if (input.provider !== "acp" || input.workspaceDirectory === undefined)
          throw new TypeError("an agent turn needs its agent and workspace");
        const customized =
          admitted.customization?.loop.kind === "extension" ||
          admitted.customization?.provider?.kind === "extension";
        const { runAdmittedAcpTurn } = await import("../agent/acp-turn.ts");
        const turn = await runAdmittedAcpTurn({
          admitted,
          journal,
          selection: input.selection,
          agent: input.agent,
          workspaceDirectory: input.workspaceDirectory,
          onProgress,
          ...(customized
            ? { refusal: "A plugin loop or plugin provider cannot drive a provider's own agent." }
            : {}),
          ...(commandExecutor === undefined ? {} : { commandExecutor }),
          ...(input.reportFailure === undefined ? {} : { onFailure: input.reportFailure }),
          ...(signal === undefined ? {} : { signal }),
        });
        outcome = turnOutcome(turn, signal);
      } else if (
        admitted.customization?.loop.kind === "extension" ||
        admitted.customization?.provider?.kind === "extension"
      ) {
        if (!input.pluginDispatcher) throw new TypeError("plugin turn dispatcher is unavailable");
        const turn = await runPluginTurn({
          admitted,
          journal,
          dispatcher: input.pluginDispatcher,
          tools: mcpTools,
          provider,
          selection,
          maxModelRequests,
          maxOutputTokens: maxOutputTokens ?? 4096,
          ...(input.recordUsage ? { recordUsage: input.recordUsage } : {}),
          ...(input.recordContributors ? { recordContributors: input.recordContributors } : {}),
          publishUsage: reportUsage,
          ...(chatCompletionsOptions ? { chat: chatCompletionsOptions } : {}),
          ...(commandExecutor ? { commandExecutor } : {}),
          ...(fetcher ? { fetcher } : {}),
          ...(signal ? { signal } : {}),
        });
        outcome = turnOutcome(turn, signal);
      } else if (provider === "chat-completions") {
        const { runAdmittedChatCompletionsFileLoop } =
          await import("../agent/chat-completions-file-turn-loop.ts");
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
          mcpTools,
          ...(commandExecutor === undefined ? {} : { commandExecutor }),
          onProgress,
          ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
          ...(input.recordContributors === undefined
            ? {}
            : { recordContributors: input.recordContributors }),
          ...(fetcher === undefined ? {} : { fetcher }),
          ...(signal === undefined ? {} : { signal }),
        });
        reportUsage(chatCompletionsUsageCalls(turn.responses));
        outcome = turnOutcome(turn, signal);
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
          mcpTools,
          ...(commandExecutor === undefined ? {} : { commandExecutor }),
          onProgress,
          ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
          ...(input.recordContributors === undefined
            ? {}
            : { recordContributors: input.recordContributors }),
          ...(fetcher === undefined ? {} : { fetcher }),
          ...(signal === undefined ? {} : { signal }),
        });
        reportUsage(messagesUsageCalls(turn.messages));
        outcome = turnOutcome(turn, signal);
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
          mcpTools,
          ...(commandExecutor === undefined ? {} : { commandExecutor }),
          onProgress,
          ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
          ...(input.recordContributors === undefined
            ? {}
            : { recordContributors: input.recordContributors }),
          ...(fetcher === undefined ? {} : { fetcher }),
          ...(signal === undefined ? {} : { signal }),
        });
        reportUsage(bedrockConverseUsageCalls(turn.responses));
        outcome = turnOutcome(turn, signal);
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
            mcpTools,
            ...(commandExecutor === undefined ? {} : { commandExecutor }),
            onProgress,
            ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
            ...(input.recordContributors === undefined
              ? {}
              : { recordContributors: input.recordContributors }),
            ...(fetcher === undefined ? {} : { fetcher }),
            ...(signal === undefined ? {} : { signal }),
          });
          reportUsage(generateContentUsageCalls(turn.responses));
          outcome = turnOutcome(turn, signal);
        } else {
          const { runAdmittedResponsesFileLoop } = await import("../agent/file-turn-loop.ts");
          const turn = await runAdmittedResponsesFileLoop({
            admitted,
            selection,
            journal,
            maxModelRequests,
            toolDescriptions,
            mcpTools,
            ...(commandExecutor === undefined ? {} : { commandExecutor }),
            onProgress,
            ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
            ...(input.recordContributors === undefined
              ? {}
              : { recordContributors: input.recordContributors }),
            ...(fetcher === undefined ? {} : { fetcher }),
            ...(signal === undefined ? {} : { signal }),
          });
          reportUsage(responsesUsageCalls(turn.responses));
          outcome = turnOutcome(turn, signal);
        }
      }
    } catch (error) {
      outcome =
        error instanceof ProviderRequestContextError
          ? { status: "context-unavailable" }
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
    runAdmitted,
    dispose(): void {
      disposed = true;
    },
  };
}

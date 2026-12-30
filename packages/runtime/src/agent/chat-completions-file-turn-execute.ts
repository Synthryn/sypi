import { toolNamesOf } from "../context/system-sections.ts";
import {
  appendAssistantMessage,
  appendToolResults,
  closeStoppedConversation,
  closeFailedProviderRequest,
  completeRefusedConversationIfSafe,
  preflightAssistantMessage,
  completeConversationSubmission,
} from "../context/request-conversation.ts";
import { ProviderRequestContextError } from "../context/request-records.ts";
import { ContextBlockedError } from "../context/compaction.ts";
import { OverflowRecovery } from "../context/overflow.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import {
  withToolContributors,
  type RecordContributors,
  type RequestContributor,
} from "../usage/contributors.ts";
import { reportedUsage, settleProviderUsage, type RecordUsage } from "../usage/reported.ts";
import { timeRequest } from "../usage/request-timing.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  answersWithJson,
  requestChatCompletions,
  type CapturedChatCompletionsOptions,
  type ChatCompletionsResult,
  type ChatCompletionsSelection,
} from "../providers/_dialects/chat-completions.ts";
import { safeFailureUsage } from "../providers/_dialects/chat-completions-results.ts";
import type { FileToolDescriptions } from "../context/tool-descriptions.ts";
import {
  buildProviderRequestIntent,
  captureProviderRequestContext,
  hasCurrentSkillAuthority,
  validateProviderRequestCapacity,
} from "../context/request-context.ts";
import { refuseBatch } from "./refused-batch.ts";
import { continueBeforeSettle } from "./settle.ts";
import { absorbLoopedStream, guardRound, noteAfterTools } from "./loop-guard.ts";
import { nudgeCutStream, nudgeStoppedTurn, STOPPED_ASK } from "./recover.ts";
import type { Journal, JournalScope, OpenJournal } from "../storage/journal.ts";
import {
  selectedToolDefinition,
  filterCurrentModelTools,
  freezeFileTurnValue,
  type SelectedModelTool,
  type FileTurnToolResult,
} from "./file-turn-core.ts";
import { executeFileToolBatch } from "./file-tool-execute.ts";
import { prepareFileToolBatch, type CommandToolExecutor } from "./file-tool-prepare.ts";
import {
  type AdmittedChatCompletionsFileTurnResult,
  type AdmittedSubmission,
  LOOP_REQUEST_PREFIX,
  result,
} from "./chat-completions-file-turn.ts";
import { isObject } from "./session-tool-definitions.ts";

export async function executeTurn(
  input: {
    readonly admitted: AdmittedSubmission;
    readonly selection: ChatCompletionsSelection;
    readonly journal: OpenJournal;
    readonly recordUsage?: RecordUsage;
    readonly recordContributors?: RecordContributors;
    readonly maxModelRequests: number;
    readonly toolDescriptions?: FileToolDescriptions;
    readonly fetcher?: typeof fetch;
    readonly onProgress?: (text: string) => void;
    readonly signal?: AbortSignal;
    readonly commandExecutor?: CommandToolExecutor;
  },
  selection: ChatCompletionsSelection,
  options: CapturedChatCompletionsOptions,
  scope: JournalScope,
  builtinToolDefinitions: readonly ControlValue[] | undefined,
  allowWrite: boolean,
  mcpTools: readonly SelectedModelTool[],
): Promise<AdmittedChatCompletionsFileTurnResult> {
  const { admitted, journal } = input;
  const responses: ChatCompletionsResult[] = [];
  const toolResults: FileTurnToolResult[] = [];
  const completedCallIds = new Set<string>();
  const recovery = new OverflowRecovery(input.fetcher, input.signal, admitted.admission);
  const refuseContext = async (): Promise<AdmittedChatCompletionsFileTurnResult> => {
    const details = {
      responses: Object.freeze(responses),
      toolResults: Object.freeze(toolResults),
    };
    return (await completeRefusedConversationIfSafe(journal, admitted))
      ? result(recovery.promoted ? "context-overflow" : "context-unavailable", details)
      : result("reconciliation-required", { reason: "provider-outcome", ...details });
  };
  const stop = async (
    interruptedRequestId?: string,
    reason: "provider-outcome" | "tool-outcome" = "provider-outcome",
  ): Promise<AdmittedChatCompletionsFileTurnResult> => {
    const details = {
      responses: Object.freeze(responses),
      toolResults: Object.freeze(toolResults),
    };
    return (await closeStoppedConversation(journal, admitted, interruptedRequestId))
      ? result("stopped", details)
      : result("reconciliation-required", { reason, ...details });
  };
  const message = admitted.admission.message;
  if (
    admitted.admission.profile.profile.profileId !== admitted.admission.profileId ||
    !isObject(message) ||
    Object.keys(message).length !== 1 ||
    typeof message["text"] !== "string" ||
    message["text"].length === 0
  ) {
    return refuseContext();
  }

  for (let roundNumber = 1; roundNumber <= input.maxModelRequests; roundNumber++) {
    if (input.signal?.aborted) return stop();
    const requestId = `${LOOP_REQUEST_PREFIX}${roundNumber}__`;
    let body: ControlObject;
    let intent: ControlObject;
    let contributors: readonly RequestContributor[];
    let advertisedMcpTools: readonly SelectedModelTool[];
    try {
      const context = await captureProviderRequestContext({
        planning: true,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        journal,
        admitted,
        requestId,
        provider: "chat-completions",
        ...(builtinToolDefinitions === undefined
          ? {}
          : { tools: toolNamesOf(builtinToolDefinitions) }),
        service: options.service,
        model: selection.model,
        chatCompletionsOptions: options,
        accountBindingId: selection.accountId,
        apiKey: selection.apiKey,
      });
      advertisedMcpTools =
        builtinToolDefinitions === undefined ? [] : filterCurrentModelTools(mcpTools);
      const toolDefinitions =
        builtinToolDefinitions === undefined
          ? undefined
          : freezeFileTurnValue([
              ...builtinToolDefinitions,
              ...advertisedMcpTools.map((tool) =>
                selectedToolDefinition("chat-completions", tool.alias, tool.entry.descriptor),
              ),
            ]);
      body = freezeFileTurnValue({
        ...context.fields,
        ...(toolDefinitions === undefined ? {} : { tools: toolDefinitions }),
      });
      const compacted = await recovery.compact({
        journal,
        admitted,
        context,
        provider: "chat-completions",
        model: selection.model,
        body,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        summarize: async (summaryBody, effectId) => {
          const summary = await requestRound({
            journal,
            scope,
            admitted,
            requestId: effectId,
            selection,
            options,
            body: summaryBody,
            intent: buildProviderRequestIntent({
              provider: "chat-completions",
              phase: "loop-round",
              accountId: selection.accountId,
              model: selection.model,
              body: summaryBody,
            }),
            contributors: [],
            advertisedMcpTools: [],
            ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
            ...(input.fetcher === undefined ? {} : { fetcher: input.fetcher }),
            ...(input.signal === undefined ? {} : { signal: input.signal }),
          });
          return {
            text: summary.status === "response" ? summary.response.text : "",
            completed: summary.status === "response" && summary.response.status === "completed",
          };
        },
        apiKey: selection.apiKey,
        outputReserve:
          options.service === "novita"
            ? options.novita.maxOutputTokens
            : options.service === "moonshot"
              ? options.moonshot.maxCompletionTokens
              : 0,
      });
      body = compacted.body;
      contributors = withToolContributors(
        compacted.contributors,
        "chat-completions",
        toolDefinitions,
      );
      intent = buildProviderRequestIntent({
        provider: "chat-completions",
        phase: "loop-round",
        accountId: selection.accountId,
        model: selection.model,
        body,
      });
      validateProviderRequestCapacity({
        provider: "chat-completions",
        body,
        model: selection.model,
        intent,
        chatCompletionsOptions: options,
      });
    } catch (error) {
      if (error instanceof ContextBlockedError) {
        if (input.signal?.aborted) return stop(error.interruptedRequestId);
        return refuseContext();
      }
      // A stopped request transform is a stop, not a context refusal.
      if (error instanceof ProviderRequestContextError)
        return input.signal?.aborted ? stop() : refuseContext();
      throw error;
    }

    const guard = guardRound(admitted, requestId, input.signal, input.onProgress);
    const round = await requestRound({
      ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
      ...(input.recordContributors === undefined
        ? {}
        : { recordContributors: input.recordContributors }),
      journal,
      scope,
      admitted,
      requestId,
      intent,
      contributors,
      advertisedMcpTools,
      selection,
      options,
      body,
      fetcher: recovery.fetcher,
      ...(guard.onProgress === undefined ? {} : { onProgress: guard.onProgress }),
      ...(guard.onReasoning === undefined ? {} : { onReasoning: guard.onReasoning }),
      ...(guard.onToolInput === undefined ? {} : { onToolInput: guard.onToolInput }),
      ...(guard.signal === undefined ? {} : { signal: guard.signal }),
    });
    await guard.settle();
    if (round.status === "context-unavailable") return refuseContext();
    const overflow = recovery.settle(
      round.response,
      responses,
      roundNumber < input.maxModelRequests,
    );
    if (overflow === "refuse") return refuseContext();
    if (overflow === "retry") continue;
    if (input.signal?.aborted) {
      const response = round.response;
      if (response?.text) {
        try {
          // Retain visible text without unfinished native calls or a completion claim.
          const assistantMessage = {
            journal,
            admitted,
            requestId,
            provider: "chat-completions" as const,
            service: options.service,
            model: selection.model,
            chatCompletionsOptions: options,
            accountBindingId: selection.accountId,
            apiKey: selection.apiKey,
            text: response.text,
            opaque: { role: "assistant", content: response.text },
          };
          const preflight = preflightAssistantMessage(assistantMessage);
          if (preflight === "ready") await appendAssistantMessage(assistantMessage);
        } catch (error) {
          if (!(error instanceof ProviderRequestContextError)) throw error;
        }
      }
      if (response) responses.push(response);
      return stop(
        round.status === "reconcile" && round.reason === "provider-outcome" ? requestId : undefined,
      );
    }
    if (guard.tripped()) {
      if (
        (await absorbLoopedStream({
          admitted,
          journal,
          requestId,
          roundNumber,
          recorded: round.status === "response",
        })) === "refused"
      )
        return refuseContext();
      continue;
    }
    if (round.status === "reconcile") {
      if (round.response) responses.push(round.response);
      const cut = { admitted, journal, roundNumber, requestId };
      if (roundNumber < input.maxModelRequests && (await nudgeCutStream(round, cut))) continue;
      // A model request has no workspace effect: once it is closed, the session carries on with its
      // next message and the client shows a plain provider failure.
      const closed =
        round.reason === "provider-outcome" &&
        (await closeFailedProviderRequest(journal, admitted, requestId, round.response));
      return result("reconciliation-required", {
        reason: round.reason,
        ...(closed ? { closed: true as const } : {}),
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const response = round.response;
    responses.push(response);
    if (
      response.status === "incomplete" &&
      response.error.kind === "provider-incomplete" &&
      response.error.reason === "insufficient_system_resource" &&
      roundNumber < input.maxModelRequests &&
      (await nudgeStoppedTurn({ admitted, journal, roundNumber, hostBusy: true })) === "nudged"
    )
      continue;
    if (response.status !== "completed") {
      await completeConversationSubmission(journal, admitted);
      return result("provider-failed", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    let replyText = response.text;
    if (
      response.toolCalls.length === 0 &&
      replyText.trim() === "" &&
      roundNumber < input.maxModelRequests
    ) {
      const nudged = await nudgeStoppedTurn({ admitted, journal, roundNumber });
      if (nudged === "nudged") continue;
      if (nudged === "exhausted") replyText = STOPPED_ASK;
    }
    const opaque = assistantProjection(response);
    try {
      await appendAssistantMessage({
        journal,
        admitted,
        requestId,
        provider: "chat-completions",
        service: options.service,
        model: selection.model,
        chatCompletionsOptions: options,
        accountBindingId: selection.accountId,
        apiKey: selection.apiKey,
        text: response.text,
        opaque,
      });
    } catch (error) {
      if (error instanceof ContextBlockedError) {
        if (input.signal?.aborted) return stop(error.interruptedRequestId);
        return refuseContext();
      }
      // A stopped request transform is a stop, not a context refusal.
      if (error instanceof ProviderRequestContextError)
        return input.signal?.aborted ? stop() : refuseContext();
      throw error;
    }
    if (response.toolCalls.length === 0) {
      if (
        roundNumber < input.maxModelRequests &&
        (await continueBeforeSettle({ admitted, journal, requestId, signal: input.signal }))
      )
        continue;
      await completeConversationSubmission(journal, admitted);
      return result("completed", {
        text: replyText,
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    if (options.service === "local" && options.local.capabilities === "none") {
      await completeConversationSubmission(journal, admitted);
      return result("invalid-tool-batch", {
        reason: "unsupported-tool",
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const batch = prepareFileToolBatch(
      response.toolCalls,
      completedCallIds,
      true,
      allowWrite,
      input.commandExecutor !== undefined,
      input.admitted.skillResources !== undefined,
      mcpTools,
      advertisedMcpTools,
    );
    if (batch.status !== "valid") {
      const callIds = response.toolCalls.map(({ callId }) => callId);
      const answers =
        roundNumber < input.maxModelRequests
          ? refuseBatch(journal, admitted, response.toolCalls, completedCallIds, batch.reason)
          : undefined;
      if (answers) {
        toolResults.push(...answers);
        await appendToolResults({
          journal,
          admitted,
          results: answers,
          provider: "chat-completions",
          service: options.service,
          model: selection.model,
          chatCompletionsOptions: options,
          accountBindingId: selection.accountId,
        });
        for (const callId of callIds) completedCallIds.add(callId);
        continue;
      }
      await completeConversationSubmission(journal, admitted);
      return result("invalid-tool-batch", {
        reason: batch.reason,
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    for (const call of batch.calls) completedCallIds.add(call.callId);

    const execution = await executeFileToolBatch(
      admitted,
      batch.calls,
      input.signal,
      input.commandExecutor,
      requestId,
      journal,
    );
    toolResults.push(...execution.toolResults);
    await appendToolResults({
      ...(input.signal ? { signal: input.signal } : {}),
      journal,
      admitted,
      results: execution.toolResults,
      provider: "chat-completions",
      service: options.service,
      model: selection.model,
      chatCompletionsOptions: options,
      accountBindingId: selection.accountId,
    });
    if (execution.status === "stopped") return stop(undefined, "tool-outcome");
    if (execution.status === "reconcile") {
      return result("reconciliation-required", {
        reason: "tool-outcome",
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    if (roundNumber === input.maxModelRequests) {
      // Every tool result of this round is stored, so the turn closes cleanly and Continue can resume it.
      await completeConversationSubmission(journal, admitted);
      return result("continuation-required", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    await noteAfterTools({ admitted, journal, roundNumber, calls: batch.calls });
  }

  return result("continuation-required", {
    responses: Object.freeze(responses),
    toolResults: Object.freeze(toolResults),
  });
}

function assistantProjection(
  response: Extract<ChatCompletionsResult, { status: "completed" }>,
): ControlObject {
  const reasoning =
    response.reasoningContent === undefined
      ? {}
      : response.provider === "deepseek-chat-completions" ||
          response.provider === "fireworks-chat-completions" ||
          response.provider === "moonshot-chat-completions"
        ? { reasoning_content: response.reasoningContent }
        : response.provider === "stepfun-chat-completions" ||
            response.provider === "cerebras-chat-completions" ||
            response.provider === "groq-chat-completions"
          ? { reasoning: response.reasoningContent }
          : {};
  const nativeDetails =
    response.provider === "openrouter-chat-completions" && response.reasoningDetails !== undefined
      ? { reasoning_details: response.reasoningDetails }
      : {};
  if (response.toolCalls.length === 0) {
    return { role: "assistant", content: response.text, ...reasoning, ...nativeDetails };
  }
  return {
    role: "assistant",
    content:
      response.provider === "moonshot-chat-completions"
        ? response.text
        : response.text.length === 0
          ? null
          : response.text,
    ...reasoning,
    ...nativeDetails,
    tool_calls: response.toolCalls.map(({ callId, name, arguments: args }) => ({
      id: callId,
      type: "function",
      function: { name, arguments: args },
    })),
  };
}

async function requestRound(input: {
  readonly journal: Journal;
  readonly recordUsage?: RecordUsage;
  readonly recordContributors?: RecordContributors;
  readonly scope: AdmittedSubmission["admission"]["scope"];
  readonly admitted: AdmittedSubmission;
  readonly requestId: string;
  readonly intent: ControlObject;
  readonly contributors: readonly RequestContributor[];
  readonly advertisedMcpTools: readonly SelectedModelTool[];
  readonly selection: ChatCompletionsSelection;
  readonly options: CapturedChatCompletionsOptions;
  readonly body: ControlObject;
  readonly fetcher?: typeof fetch;
  readonly onProgress?: (text: string) => void;
  readonly onReasoning?: (text: string) => void;
  readonly onToolInput?: (text: string) => void;
  readonly signal?: AbortSignal;
}): Promise<
  | { readonly status: "context-unavailable" }
  | { readonly status: "response"; readonly response: ChatCompletionsResult }
  | {
      readonly status: "reconcile";
      readonly reason: "provider-intent" | "provider-outcome";
      readonly response?: ChatCompletionsResult;
    }
> {
  try {
    const receipt = await input.journal.recordIntent(input.scope, input.requestId, input.intent);
    if (!receipt.created) return { status: "reconcile", reason: "provider-intent" };
    try {
      input.recordContributors?.({
        scope: input.scope,
        effectId: input.requestId,
        intentSequence: receipt.sequence,
        contributors: input.contributors,
      });
    } catch {
      // Observational sidecar failures never change effect authorization or results.
    }
  } catch {
    return { status: "reconcile", reason: "provider-intent" };
  }

  const timer = timeRequest(input.onProgress, !answersWithJson(input.options));
  let response: ChatCompletionsResult;
  try {
    const request = {
      selection: input.selection,
      body: input.body,
      service: input.options.service,
      ...(input.options.service === "local" ? { local: input.options.local } : {}),
      ...("thinking" in input.options && input.options.thinking !== undefined
        ? { thinking: input.options.thinking }
        : {}),
      ...(input.options.service === "cerebras" ? { cerebras: input.options.cerebras } : {}),
      ...(input.options.service === "groq" ? { groq: input.options.groq } : {}),
      ...(input.options.service === "fireworks" ? { fireworks: input.options.fireworks } : {}),
      ...(input.options.service === "openrouter" ? { openrouter: input.options.openrouter } : {}),
      ...(input.options.service === "venice" ? { venice: input.options.venice } : {}),
      ...(input.options.service === "coreweave" ? { coreweave: input.options.coreweave } : {}),
      ...(input.options.service === "novita" ? { novita: input.options.novita } : {}),
      ...(input.options.service === "moonshot" ? { moonshot: input.options.moonshot } : {}),
      onProgress: timer.onProgress,
      ...(input.onReasoning === undefined ? {} : { onReasoning: input.onReasoning }),
      ...(input.onToolInput === undefined ? {} : { onToolInput: input.onToolInput }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    if (
      !hasCurrentSkillAuthority(input.admitted) ||
      filterCurrentModelTools(input.advertisedMcpTools).length !== input.advertisedMcpTools.length
    ) {
      try {
        const receipt = await input.journal.recordResult(input.scope, input.requestId, "cancelled");
        if (!receipt.created) return { status: "reconcile", reason: "provider-outcome" };
      } catch {
        return { status: "reconcile", reason: "provider-outcome" };
      }
      return { status: "context-unavailable" };
    }
    response = input.fetcher
      ? await requestChatCompletions(request, input.fetcher)
      : await requestChatCompletions(request);
  } catch {
    return { status: "reconcile", reason: "provider-outcome" };
  }
  if (response.status === "unknown") {
    return { status: "reconcile", reason: "provider-outcome", response };
  }

  if (response.status === "completed") {
    const preflight = preflightAssistantMessage({
      admitted: input.admitted,
      requestId: input.requestId,
      provider: "chat-completions",
      service: input.options.service,
      model: input.selection.model,
      chatCompletionsOptions: input.options,
      accountBindingId: input.selection.accountId,
      apiKey: input.selection.apiKey,
      text: response.text,
      opaque: assistantProjection(response),
    });
    if (preflight !== "ready") {
      const reflects = (value: string) =>
        input.selection.apiKey !== "" && reflectsSelectedCredential(value, input.selection.apiKey);
      const projection =
        preflight === "capacity-exceeded"
          ? response
          : {
              provider: response.provider,
              accountId: reflects(response.accountId) ? "" : response.accountId,
              model: reflects(response.model) ? "" : response.model,
              text: reflects(response.text) ? "" : response.text,
              ...(response.reasoningContent === null ? { reasoningContent: null } : {}),
              ...(typeof response.reasoningContent === "string" &&
              !reflects(response.reasoningContent)
                ? { reasoningContent: response.reasoningContent }
                : {}),
              toolCalls: Object.freeze([]),
              usage: safeFailureUsage(response.usage, input.selection.apiKey),
              events: Object.freeze([]),
            };
      response = Object.freeze({
        ...projection,
        status: "incomplete" as const,
        error: {
          kind: "provider-incomplete" as const,
          reason:
            preflight === "capacity-exceeded"
              ? ("assistant-record-capacity-exceeded" as const)
              : ("assistant-record-credential-reflected" as const),
        },
      });
    }
  }

  try {
    const receipt = await settleProviderUsage({
      journal: input.journal,
      scope: input.scope,
      effectId: input.requestId,
      outcome:
        response.status === "completed"
          ? "completed"
          : response.status === "cancelled"
            ? "cancelled"
            : "failed",
      call: () =>
        reportedUsage(
          "chat-completions",
          input.requestId.startsWith("context-summary:")
            ? 1
            : Number(input.requestId.slice(LOOP_REQUEST_PREFIX.length, -2)),
          response,
        ),
      timing: timer.timing(),
      ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
    });
    if (!receipt.created) return { status: "reconcile", reason: "provider-outcome", response };
  } catch {
    return { status: "reconcile", reason: "provider-outcome", response };
  }
  return { status: "response", response };
}

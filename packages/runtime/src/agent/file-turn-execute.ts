import { toolNamesOf } from "../context/system-sections.ts";
import {
  appendAssistantMessage,
  appendToolResults,
  closeStoppedConversation as closeStoppedSubmission,
  completeRefusedConversationIfSafe,
  closeFailedProviderRequest,
  completeConversationSubmission,
} from "../context/request-conversation.ts";
import { ProviderRequestContextError } from "../context/request-records.ts";
import { ContextBlockedError } from "../context/compaction.ts";
import { OverflowRecovery } from "../context/overflow.ts";
import {
  withToolContributors,
  type RecordContributors,
  type RequestContributor,
} from "../usage/contributors.ts";
import { reportedUsage, settleProviderUsage, type RecordUsage } from "../usage/reported.ts";
import { timeRequest } from "../usage/request-timing.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  requestResponses,
  type ResponsesResult,
  type ResponsesSelection,
} from "../providers/_dialects/responses.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import {
  buildProviderRequestIntent,
  captureProviderRequestContext,
  hasCurrentSkillAuthority,
  validateProviderRequestCapacity,
} from "../context/request-context.ts";
import {
  nativeCompactBody,
  carriedItemsLeftNoRoom,
  replanConsent,
  type ReplanConsent,
  nativeResponsesSummary,
  priorNativeItems,
  supportsNativeCompaction,
} from "./responses-native-compaction.ts";
import { refuseBatch } from "./refused-batch.ts";
import { continueBeforeSettle } from "./settle.ts";
import { absorbLoopedStream, guardRound, noteAfterTools } from "./loop-guard.ts";
import { nudgeCutStream, nudgeStoppedTurn, STOPPED_ASK } from "./recover.ts";
import type { ConversationRequestCut } from "../storage/conversation.ts";
import type { Journal, JournalScope, OpenJournal } from "../storage/journal.ts";
import {
  selectedToolDefinition,
  filterCurrentModelTools,
  freezeFileTurnValue,
  type SelectedModelTool,
  type FileTurnToolResult,
  hasExactKeys,
} from "./file-turn-core.ts";
import { executeFileToolBatch } from "./file-tool-execute.ts";
import { prepareFileToolBatch, type CommandToolExecutor } from "./file-tool-prepare.ts";
import {
  type AdmittedResponsesFileTurnResult,
  type AdmittedSubmission,
  CONTINUATION_REQUEST_ID,
  type FileTurnMode,
  INITIAL_REQUEST_ID,
  LOOP_REQUEST_PREFIX,
  result,
} from "./file-turn.ts";
import { isObject } from "./session-tool-definitions.ts";

function responseOutput(response: ResponsesResult): readonly ControlValue[] | undefined {
  const event = response.events.findLast((candidate) => candidate.type === "response.completed");
  const value = event?.payload["response"];
  if (value === undefined || !isObject(value)) return undefined;
  const output = value["output"];
  return Array.isArray(output) ? output : undefined;
}

function outputReflectsCredential(value: ControlValue, apiKey: string): boolean {
  if (typeof value === "string") return reflectsSelectedCredential(value, apiKey);
  if (Array.isArray(value)) return value.some((entry) => outputReflectsCredential(entry, apiKey));
  if (isObject(value)) {
    return Object.entries(value).some(
      ([key, entry]) =>
        reflectsSelectedCredential(key, apiKey) ||
        (entry !== undefined && outputReflectsCredential(entry, apiKey)),
    );
  }
  return false;
}

export async function executeTurn(
  admitted: AdmittedSubmission,
  selection: ResponsesSelection,
  journal: OpenJournal,
  fetcher: typeof fetch | undefined,
  mode: FileTurnMode,
  maxModelRequests: number,
  scope: JournalScope,
  onProgress: ((text: string) => void) | undefined,
  builtinDefinitions: readonly ControlValue[],
  allowWrite: boolean,
  commandExecutor: CommandToolExecutor | undefined,
  signal: AbortSignal | undefined,
  recordUsage: RecordUsage | undefined,
  recordContributors: RecordContributors | undefined,
  mcpTools: readonly SelectedModelTool[],
): Promise<AdmittedResponsesFileTurnResult> {
  const admission = admitted.admission;
  const nativeProvider =
    selection.service === "xai"
      ? "xai-responses"
      : selection.service === "azure"
        ? "azure-responses"
        : "responses";
  const responsesService = nativeProvider === "xai-responses" ? undefined : selection.service;
  const message = admission.message;
  const toolResults: FileTurnToolResult[] = [];
  const responses: ResponsesResult[] = [];
  const completedCallIds = new Set<string>();
  const recovery = new OverflowRecovery(fetcher, signal, admitted.admission);
  const refuseContext = async (): Promise<AdmittedResponsesFileTurnResult> => {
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
  ): Promise<AdmittedResponsesFileTurnResult> => {
    const details = {
      responses: Object.freeze(responses),
      toolResults: Object.freeze(toolResults),
    };
    return (await closeStoppedSubmission(journal, admitted, interruptedRequestId))
      ? result("stopped", details)
      : result("reconciliation-required", { reason, ...details });
  };
  if (
    admission.profile.profile.profileId !== admission.profileId ||
    !isObject(message) ||
    !hasExactKeys(message, ["text"]) ||
    typeof message["text"] !== "string" ||
    message["text"].length === 0
  ) {
    return refuseContext();
  }

  let planWithoutProviderItems: ReplanConsent | undefined;
  for (let roundNumber = 1; roundNumber <= maxModelRequests; roundNumber++) {
    if (signal?.aborted) return stop();
    const replan = planWithoutProviderItems;
    const withoutProviderItems = replan !== undefined;
    planWithoutProviderItems = undefined;
    let carriedCut: ConversationRequestCut | undefined;
    const bounded = mode === "bounded";
    const requestId = bounded
      ? roundNumber === 1
        ? INITIAL_REQUEST_ID
        : CONTINUATION_REQUEST_ID
      : `${LOOP_REQUEST_PREFIX}${roundNumber}__`;
    let body: ControlObject;
    let intent: ControlObject;
    let contributors: readonly RequestContributor[];
    let advertisedMcpTools: readonly SelectedModelTool[];
    try {
      const context = await captureProviderRequestContext({
        planning: true,
        ...(signal === undefined ? {} : { signal }),
        journal,
        admitted,
        requestId,
        provider: nativeProvider,
        tools: toolNamesOf(builtinDefinitions),
        accountBindingId: selection.accountId,
        apiKey: selection.apiKey,
        ...(responsesService === undefined ? {} : { responsesService }),
        ...(selection.azureResourceHost === undefined
          ? {}
          : { azureResourceHost: selection.azureResourceHost }),
        ...(selection.metaOptions === undefined ? {} : { metaOptions: selection.metaOptions }),
        model: selection.model,
        ...(withoutProviderItems ? { withoutProviderItems } : {}),
      });
      carriedCut = context.cut;
      advertisedMcpTools = filterCurrentModelTools(mcpTools);
      const toolDefinitions = freezeFileTurnValue([
        ...builtinDefinitions,
        ...advertisedMcpTools.map((tool) =>
          selectedToolDefinition("responses", tool.alias, tool.entry.descriptor),
        ),
      ]);
      body = freezeFileTurnValue({ ...context.fields, tools: toolDefinitions });
      const phase = bounded ? (roundNumber === 1 ? "initial" : "continuation") : "loop-round";
      const compacted = await recovery.compact({
        journal,
        admitted,
        context,
        provider: nativeProvider,
        model: selection.model,
        body,
        ...(replan === undefined ? {} : { replan }),
        ...(signal === undefined ? {} : { signal }),
        summarize: async (summaryBody, effectId, native) => {
          if (native !== undefined && supportsNativeCompaction(selection)) {
            const nativeBody = nativeCompactBody(
              summaryBody,
              selection.model,
              priorNativeItems(context.cut.checkpoint, {
                providerId: context.providerId,
                accountBindingId: selection.accountId,
                model: selection.model,
              }),
            );
            const attempt = await nativeResponsesSummary({
              journal,
              scope,
              effectId: `${effectId}:native`,
              selection,
              body: nativeBody,
              intent: buildProviderRequestIntent({
                provider: nativeProvider,
                phase: "loop-round",
                accountId: selection.accountId,
                model: selection.model,
                body: nativeBody,
              }),
              fits: native,
              ...(recordUsage === undefined ? {} : { recordUsage }),
              ...(fetcher === undefined ? {} : { fetcher }),
              ...(signal === undefined ? {} : { signal }),
            });
            if (attempt !== undefined) return attempt;
          }
          const summary = await requestRound({
            journal,
            scope,
            admitted,
            requestId: effectId,
            selection,
            body: summaryBody,
            intent: buildProviderRequestIntent({
              provider: nativeProvider,
              phase: "loop-round",
              accountId: selection.accountId,
              model: selection.model,
              body: summaryBody,
              ...(selection.azureResourceHost === undefined
                ? {}
                : { azureResourceHost: selection.azureResourceHost }),
            }),
            contributors: [],
            advertisedMcpTools: [],
            ...(recordUsage === undefined ? {} : { recordUsage }),
            ...(fetcher === undefined ? {} : { fetcher }),
            ...(signal === undefined ? {} : { signal }),
          });
          return {
            text: summary.status === "response" ? summary.response.text : "",
            completed: summary.status === "response" && summary.response.status === "completed",
          };
        },
        apiKey: selection.apiKey,
        outputReserve: selection.metaOptions?.maxOutputTokens ?? 0,
      });
      body = compacted.body;
      contributors = withToolContributors(compacted.contributors, "responses", toolDefinitions);
      intent = buildProviderRequestIntent({
        provider: nativeProvider,
        phase,
        accountId: selection.accountId,
        model: selection.model,
        body,
        ...(selection.azureResourceHost === undefined
          ? {}
          : { azureResourceHost: selection.azureResourceHost }),
      });
      validateProviderRequestCapacity({
        provider: nativeProvider,
        body,
        model: selection.model,
        intent,
        ...(responsesService === undefined ? {} : { responsesService }),
      });
    } catch (error) {
      if (error instanceof ContextBlockedError) {
        if (signal?.aborted) return stop(error.interruptedRequestId);
        if (
          carriedCut !== undefined &&
          carriedItemsLeftNoRoom(error, carriedCut, withoutProviderItems)
        ) {
          planWithoutProviderItems = replanConsent(error);
          roundNumber--;
          continue;
        }
        return refuseContext();
      }
      // A stopped request transform is a stop, not a context refusal.
      if (error instanceof ProviderRequestContextError)
        return signal?.aborted ? stop() : refuseContext();
      throw error;
    }
    const guard = guardRound(admitted, requestId, signal, onProgress, !bounded);
    const round = await requestRound({
      ...(recordUsage === undefined ? {} : { recordUsage }),
      ...(recordContributors === undefined ? {} : { recordContributors }),
      journal,
      scope,
      admitted,
      requestId,
      intent,
      contributors,
      advertisedMcpTools,
      selection,
      body,
      ...(guard.onProgress === undefined ? {} : { onProgress: guard.onProgress }),
      ...(guard.onReasoning === undefined ? {} : { onReasoning: guard.onReasoning }),
      ...(guard.onToolInput === undefined ? {} : { onToolInput: guard.onToolInput }),
      fetcher: recovery.fetcher,
      ...(guard.signal === undefined ? {} : { signal: guard.signal }),
    });
    await guard.settle();
    if (round.status === "context-unavailable") return refuseContext();
    const overflow = recovery.settle(
      round.response,
      responses,
      !bounded && roundNumber < maxModelRequests,
    );
    if (overflow === "refuse") return refuseContext();
    if (overflow === "retry") continue;
    if (signal?.aborted) {
      const stoppedResponse = round.response;
      if (stoppedResponse?.text) {
        try {
          // Preserve received text, never unfinished native tool calls or a completion claim.
          await appendAssistantMessage({
            journal,
            admitted,
            requestId,
            provider: nativeProvider,
            ...(responsesService === undefined ? {} : { responsesService }),
            ...(selection.azureResourceHost === undefined
              ? {}
              : { azureResourceHost: selection.azureResourceHost }),
            ...(selection.metaOptions === undefined ? {} : { metaOptions: selection.metaOptions }),
            model: selection.model,
            accountBindingId: selection.accountId,
            apiKey: selection.apiKey,
            text: stoppedResponse.text,
            opaque: [{ role: "assistant", content: stoppedResponse.text }],
          });
        } catch (error) {
          if (!(error instanceof ProviderRequestContextError)) throw error;
        }
      }
      if (round.response) responses.push(round.response);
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
      if (!bounded && roundNumber < maxModelRequests && (await nudgeCutStream(round, cut)))
        continue;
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
    if (response.status !== "completed") {
      await completeConversationSubmission(journal, admitted);
      return result("provider-failed", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    const providerOutput = responseOutput(response);
    if (!providerOutput) {
      return result("reconciliation-required", {
        reason: "provider-outcome",
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    if (
      reflectsSelectedCredential(response.text, selection.apiKey) ||
      outputReflectsCredential(providerOutput, selection.apiKey)
    ) {
      const usage: Record<string, ControlValue> = {};
      for (const key of ["input_tokens", "output_tokens", "total_tokens"]) {
        const count = response.usage?.[key];
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0)
          usage[key] = count;
      }
      responses[responses.length - 1] = Object.freeze({
        ...response,
        status: "unknown",
        accountId: reflectsSelectedCredential(response.accountId, selection.apiKey)
          ? ""
          : response.accountId,
        model: reflectsSelectedCredential(response.model, selection.apiKey) ? "" : response.model,
        text: reflectsSelectedCredential(response.text, selection.apiKey) ? "" : response.text,
        events: Object.freeze([]),
        toolCalls: Object.freeze([]),
        usage: Object.keys(usage).length === 0 ? null : Object.freeze(usage),
        error: Object.freeze({ kind: "protocol", reason: "credential-reflected-in-response" }),
      });
      return refuseContext();
    }
    let replyText = response.text;
    if (
      !bounded &&
      response.toolCalls.length === 0 &&
      replyText.trim() === "" &&
      roundNumber < maxModelRequests
    ) {
      const nudged = await nudgeStoppedTurn({ admitted, journal, roundNumber });
      if (nudged === "nudged") continue;
      if (nudged === "exhausted") replyText = STOPPED_ASK;
    }
    try {
      await appendAssistantMessage({
        journal,
        admitted,
        requestId,
        provider: nativeProvider,
        ...(responsesService === undefined ? {} : { responsesService }),
        ...(selection.azureResourceHost === undefined
          ? {}
          : { azureResourceHost: selection.azureResourceHost }),
        ...(selection.metaOptions === undefined ? {} : { metaOptions: selection.metaOptions }),
        model: selection.model,
        accountBindingId: selection.accountId,
        apiKey: selection.apiKey,
        text: response.text,
        opaque: providerOutput,
      });
    } catch (error) {
      if (error instanceof ContextBlockedError) {
        if (signal?.aborted) return stop(error.interruptedRequestId);
        return refuseContext();
      }
      // A stopped request transform is a stop, not a context refusal.
      if (error instanceof ProviderRequestContextError)
        return signal?.aborted ? stop() : refuseContext();
      throw error;
    }
    if (response.toolCalls.length === 0) {
      if (
        !bounded &&
        roundNumber < maxModelRequests &&
        (await continueBeforeSettle({ admitted, journal, requestId, signal }))
      )
        continue;
      await completeConversationSubmission(journal, admitted);
      return result("completed", {
        text: replyText,
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    // The legacy bounded API leaves a second tool batch for an explicit continuation.
    if (bounded && roundNumber === maxModelRequests) {
      return result("continuation-required", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const batch = prepareFileToolBatch(
      response.toolCalls,
      completedCallIds,
      true,
      allowWrite,
      commandExecutor !== undefined,
      admitted.skillResources !== undefined,
      mcpTools,
      advertisedMcpTools,
    );
    if (batch.status !== "valid") {
      const callIds = response.toolCalls.map(({ callId }) => callId);
      const answers =
        roundNumber < maxModelRequests
          ? refuseBatch(journal, admitted, response.toolCalls, completedCallIds, batch.reason)
          : undefined;
      if (answers) {
        toolResults.push(...answers);
        await appendToolResults({
          journal,
          admitted,
          results: answers,
          provider: nativeProvider,
          ...(responsesService === undefined ? {} : { responsesService }),
          ...(selection.azureResourceHost === undefined
            ? {}
            : { azureResourceHost: selection.azureResourceHost }),
          ...(selection.metaOptions === undefined ? {} : { metaOptions: selection.metaOptions }),
          model: selection.model,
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
      signal,
      commandExecutor,
      requestId,
      journal,
    );
    toolResults.push(...execution.toolResults);
    await appendToolResults({
      ...(signal ? { signal } : {}),
      journal,
      admitted,
      results: execution.toolResults,
      provider: nativeProvider,
      ...(responsesService === undefined ? {} : { responsesService }),
      ...(selection.azureResourceHost === undefined
        ? {}
        : { azureResourceHost: selection.azureResourceHost }),
      ...(selection.metaOptions === undefined ? {} : { metaOptions: selection.metaOptions }),
      model: selection.model,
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

    // The next request is rebuilt from its newly persisted causal cut, not this local projection.
    if (roundNumber === maxModelRequests) {
      // Every tool result of this round is stored, so the turn closes cleanly and Continue can resume it.
      await completeConversationSubmission(journal, admitted);
      return result("continuation-required", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    if (!bounded) await noteAfterTools({ admitted, journal, roundNumber, calls: batch.calls });
  }

  return result("continuation-required", {
    responses: Object.freeze(responses),
    toolResults: Object.freeze(toolResults),
  });
}

async function requestRound(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: Journal;
  readonly recordUsage?: RecordUsage;
  readonly recordContributors?: RecordContributors;
  readonly scope: AdmittedSubmission["admission"]["scope"];
  readonly requestId: string;
  readonly intent: ControlObject;
  readonly contributors: readonly RequestContributor[];
  readonly advertisedMcpTools: readonly SelectedModelTool[];
  readonly selection: ResponsesSelection;
  readonly body: ControlObject;
  readonly fetcher?: typeof fetch;
  readonly onProgress?: (text: string) => void;
  readonly onReasoning?: (text: string) => void;
  readonly onToolInput?: (text: string) => void;
  readonly signal?: AbortSignal;
}): Promise<
  | { readonly status: "context-unavailable" }
  | { readonly status: "response"; readonly response: ResponsesResult }
  | {
      readonly status: "reconcile";
      readonly reason: "provider-intent" | "provider-outcome";
      readonly response?: ResponsesResult;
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

  const timer = timeRequest(input.onProgress);
  let response: ResponsesResult;
  try {
    const request = {
      selection: input.selection,
      body: input.body,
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
      ? await requestResponses(request, input.fetcher)
      : await requestResponses(request);
  } catch {
    return { status: "reconcile", reason: "provider-outcome" };
  }
  if (response.status === "unknown") {
    return { status: "reconcile", reason: "provider-outcome", response };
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
          "responses",
          input.requestId === INITIAL_REQUEST_ID
            ? 1
            : input.requestId === CONTINUATION_REQUEST_ID
              ? 2
              : input.requestId.startsWith("context-summary:")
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

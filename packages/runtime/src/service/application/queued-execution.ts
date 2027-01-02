import { wakeForAgent } from "./child-delivery.ts";
import { endDelegation } from "./delegated-end.ts";
import { clientOfRun } from "./run-window.ts";
import {
  appendAdmittedUserMessage,
  closeUnknownOutcome,
  completeRefusedConversationIfSafe,
} from "../../context/request-conversation.ts";
import { debitContinuationAllowance } from "../../plugins/continuation-allowance.ts";
import { takeRequestRefusal } from "../../plugins/request-transforms.ts";
import { providerSlots } from "../../profiles/child-work.ts";
import { isDiskFull, onceSpaceReturns } from "../../storage/full-disk.ts";
import { bindingForRole, isModelRole, turnRoleFor } from "../../profiles/model-roles.ts";
import { userImages } from "../../sessions/image-parts.ts";
import {
  describeRejection,
  describeStreamFailure,
  describeTransportFailure,
} from "../provider-failure.ts";
import { noteStop } from "../../context/request-notes.ts";
import { recordLimitFailure } from "../../context/compaction-text.ts";
import { contextSettings, requestBudget } from "../../profiles/context-settings.ts";
import { handoffTool } from "../../plugins/handoff.ts";
import type { SelectedModelTool } from "../../plugins/tools.ts";
import type { SelectedMcpTool } from "../../agent/file-turn-core.ts";
import { runToolsFor } from "../../agent/run-tools.ts";
import { consentMcpTools } from "../../mcp/tool-consent.ts";
import { registerUnattendedRun } from "../../service/unattended-grants.ts";
import {
  isReadOnlySubmission,
  isUnattendedSubmission,
  unattendedGrantIds,
} from "../../sessions/admission-ceiling.ts";
import { watchUnattendedRun } from "../../sessions/unattended-refusals.ts";
import type { ContributorObservation } from "../../usage/contributors.ts";
import { neutralUsage, type UsageObservation } from "../../usage/reported.ts";
import { pricedUsage } from "../usage-price.ts";
import { addCall } from "./dispatch/command-invoke-callbacks.ts";
import { toolDefinitionsWithDescriptions } from "../../agent/file-turn.ts";
import type { ControlObject } from "../../../../protocol/src/session-contract.ts";
import { keptText, type SessionViewFailure } from "../../storage/session-views.ts";
import { liveReply } from "./reply-draft.ts";
import {
  projectRuntimeCommandResult,
  type RuntimeCommandApprovalOptions,
} from "../../sessions/command-execution.ts";
import {
  issueClientSelectionToken,
  type ClientSubmitResult,
} from "../../sessions/client-submit.ts";
import {
  clearRunEditFormat,
  editToolDescription,
  resolveEditFormat,
  setRunEditFormat,
} from "../../tools/edit-formats/index.ts";
import { captureFileToolDescriptions } from "../../context/tool-descriptions.ts";
import { backgroundCommandsEnabled } from "../../agent/session-tool-definitions.ts";
import { registerPrivateConversationOrigin } from "../../context/request-context.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
  type ClientTurnUsage,
} from "../../sessions/client-turn-peer.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import { type SessionContext, CLIENT_ID, type ActiveTurn } from "./runtime-state.ts";
import { direnvPorts, isolatedCommandRoot } from "./command-environment-prompts.ts";
import { sameExecution } from "../../sessions/command-result.ts";
import { executionOf, appendEvent, storeView } from "./session-state.ts";
import { notify, controlValue } from "./rpc-frames.ts";
import { rolesOf, providerBindingForReferences, selectionFor } from "./provider-binding.ts";
import { connectionNeverMade } from "./transcript.ts";
import { sharingUploadScope } from "../../providers/anthropic/image-files.ts";
import { keepaliveRun, warmerFor } from "../../providers/anthropic/cache-warmer.ts";
import { retryingFetch } from "../../providers/_shared/transient-retry.ts";
import { contextWindowNotice, withRequestTuning } from "../../providers/_shared/model-controls.ts";
import { randomUUID } from "node:crypto";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { keyOf } from "../../sessions/child-fallback.ts";
import {
  admittedFallback,
  nextFallback,
  newFallbackState,
} from "../../sessions/provider-fallback.ts";
import { accountRouting, modelChain } from "./account-routing.ts";
import { promotionOffer, resendCause, resendNotice } from "./resend-decision.ts";
import type { RuntimeContext } from "./context.ts";
import { stopOnAbort } from "./idle-lifecycle.ts";
import { approveCommandsIn, ownersOfAdmitted, runGrants, runHostScope } from "./folder-owners.ts";
export type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
export function installQueuedExecution(ctx: RuntimeContext): void {
  ctx.executeQueued = executeQueued;
  ctx.modelFallback = newFallbackState();

  async function executeQueued(
    current: SessionContext,
    admitted: Admitted,
    connectionId: string,
    approvalSettingsForRequest: RuntimeCommandApprovalOptions,
    mcpTools?: readonly SelectedModelTool[],
    childSignal?: AbortSignal,
    serviceTier?: string,
  ): Promise<void> {
    if (ctx.generatedConversationProfiles.has(current.execution.profileId))
      registerPrivateConversationOrigin(admitted, {
        profileId: current.execution.profileId,
        sessionId: current.identity.sessionId,
        runtimeId: current.identity.runtimeId,
      });
    const actualExecution = executionOf(admitted);
    const sendFrame = ctx.fanoutOf(current.identity.sessionId);
    const folder = await ownersOfAdmitted(ctx, admitted.admission.frozenSelection);
    // A pre-approved unattended run sees only its listed grants and is never put to a person.
    const listed = unattendedGrantIds(admitted.admission, admitted.grantAuthority !== undefined);
    const grants = runGrants(folder, listed);
    const priorSubmission = current.projection.submissions.find(
      (submission) =>
        submission.clientId === admitted.admission.scope.clientId &&
        submission.submissionId === admitted.admission.scope.submissionId,
    );
    if (
      priorSubmission &&
      priorSubmission.terminal !== null &&
      priorSubmission.execution !== null &&
      sameExecution(actualExecution, priorSubmission.execution)
    ) {
      return;
    }
    const commandExecutor = (() => {
      if (!admitted.commandAuthorityAvailable) return undefined;
      // An isolated child's commands run in its own copy and are always asked.
      const childRoot = isolatedCommandRoot(admitted, folder.workspace.directory);
      const owned = folder.commands.createTurnExecutor({
        admitted,
        ...(childRoot === undefined ? {} : { isolatedRoot: childRoot }),
        journal: ctx.journal,
        ...(backgroundCommandsEnabled()
          ? {
              jobs: {
                manager: ctx.runTools.jobs,
                sink: () => runToolsFor(ctx.journal)?.sinkFor(admitted.admission.scope),
              },
            }
          : {}),
        approval: approvalSettingsForRequest,
        ...(ctx.usageReceipts === undefined ? {} : { usageReceipts: ctx.usageReceipts }),
        requestUserApproval: approveCommandsIn(ctx, folder),
        agentEnvironment: direnvPorts({
          broker: ctx.runTools.asks,
          sink: (event) => appendEvent(current, event, ctx.fanout),
          identity: current.identity,
        }),
        grants,
      });
      return Object.freeze({
        timeoutMs: folder.commands.commandTimeoutMs,
        ...(owned.decide === undefined ? {} : { decide: owned.decide }),
        execute: async (input: Parameters<typeof owned.execute>[0]) => {
          const result = await owned.execute(input);
          // A started job has no result to show yet; its `job.updated` events carry it.
          if (result.status === "started") return result;
          try {
            notify(
              sendFrame,
              "runtime.command.result",
              projectRuntimeCommandResult({
                identity: current.identity,
                submissionId: admitted.admission.scope.submissionId,
                call: input.call,
                execution: actualExecution,
                result,
                workspaceRoot: folder.workspace.directory,
              }),
            );
          } catch {
            // A result presentation failure cannot change the recorded command outcome.
          }
          return result;
        },
      });
    })();
    if (
      current.projection.submissions.some(
        (entry) => entry.submissionId === current.readyId && entry.terminal === null,
      )
    ) {
      appendEvent(
        current,
        {
          kind: "submission.terminal",
          clientId: CLIENT_ID,
          submissionId: current.readyId,
          outcome: "completed",
        },
        sendFrame,
      );
      appendEvent(current, { kind: "stream.completed", execution: current.execution }, sendFrame);
    }
    appendEvent(
      current,
      {
        kind: "submission.started",
        submissionId: admitted.admission.scope.submissionId,
        clientId: admitted.admission.scope.clientId,
        execution: actualExecution,
      },
      sendFrame,
    );
    ctx.pluginEvent(admitted, "run.started", "pending");
    const admittedProfile = admitted.admission.profile.profile;
    const submitted = packageSubmissions.get(admitted.admission.scope.submissionId);
    const prompt = admitted.admission.message;
    const requestedRole = admitted.admission.receipt.queue?.enqueue.references["turnRole"];
    const wantsImages =
      isRecord(prompt) &&
      typeof prompt["text"] === "string" &&
      userImages(prompt["text"]) !== undefined;
    const asked = isModelRole(requestedRole) ? requestedRole : undefined;
    const sessionKey = current.identity.sessionId;
    const turnRole = turnRoleFor({
      submitted: submitted?.role,
      asked,
      images: wantsImages,
      visionBound: rolesOf(admittedProfile).vision !== undefined,
      askedReadsImages: () => {
        const bound = ctx.providerForRole(admittedProfile, asked, undefined, {
          key: sessionKey,
          peek: true,
        });
        return ctx.accounts.readsImages(bound?.providerId, bound?.selection.model ?? "");
      },
    });
    const rolled = ctx.providerForRole(admittedProfile, turnRole, serviceTier, { key: sessionKey });
    const fallback = ctx.modelFallback;
    const submissionKey = admitted.admission.scope.submissionId;
    const run = fallback.runs.get(sessionKey);
    const resent = run?.submissionId === submissionKey ? run : undefined;
    const captured = admittedFallback(
      fallback,
      admitted.admission,
      issueClientSelectionToken(ctx.trustedSelection(current, connectionId)),
    );
    const policy = resent?.policy ?? captured.policy;
    const held = fallback.holds.get(sessionKey);
    // While `stay` holds, the model that answered in place of this one keeps answering, if the chain still names it.
    // Images go only to the model bound to read them: the chain does not say which steps can.
    const heldRef =
      rolled !== undefined &&
      turnRole !== "vision" &&
      policy.revert === "stay" &&
      held?.primary === keyOf(rolled) &&
      modelChain(policy, rolled).some((ref) => keyOf(ref) === keyOf(held.ref))
        ? held.ref
        : undefined;
    const standIn = resent?.ref ?? heldRef;
    const standInProvider =
      standIn &&
      providerBindingForReferences(
        standIn.credentialReference,
        standIn.modelReference,
        ctx.providers,
      );
    const selectedProvider = standInProvider
      ? withRequestTuning(
          standInProvider,
          ctx.requestTuning,
          (model) => ctx.accounts.supportedWindow(standInProvider.providerId, model),
          serviceTier,
        )
      : rolled;
    // A bound vision model that is gone must not hand the images to a model that cannot read them.
    const roleGone =
      turnRole === "vision" &&
      rolesOf(admittedProfile).vision !== undefined &&
      bindingForRole(rolesOf(admittedProfile), ctx.providers, "vision") === undefined;
    const selection = selectionFor(roleGone ? undefined : selectedProvider);
    if (!selection || !selectedProvider) {
      let status: "context-unavailable" | "reconciliation-required" = "context-unavailable";
      try {
        await appendAdmittedUserMessage(ctx.journal, admitted);
        if (!(await completeRefusedConversationIfSafe(ctx.journal, admitted))) {
          status = "reconciliation-required";
        }
      } catch {
        status = "reconciliation-required";
      }
      await storeView(
        current,
        admitted,
        status,
        undefined,
        ctx.journal,
        ctx.views,
        roleGone ? "role-unavailable" : "no-model-bound",
      );
      ctx.finishTurn(
        current,
        admitted,
        actualExecution,
        "failed",
        undefined,
        sendFrame,
        connectionId,
      );
      return;
    }
    const activeTurn: ActiveTurn = {
      identity: current.identity,
      submissionId: admitted.admission.scope.submissionId,
      execution: actualExecution,
      controller: new AbortController(),
      connectionId,
      sendFrame,
      session: current,
      provider: selectedProvider,
    };
    ctx.activeTurns.set(activeTurn.submissionId, activeTurn);
    // No keep-alive ping runs while this turn does; released in the `finally` below.
    const warmer = warmerFor(sessionKey, ctx.requestTuning?.cacheWarming);
    const stopSettled = stopOnAbort(ctx, activeTurn, childSignal);
    ctx.approvalChannels.set(actualExecution.runId, {
      sendFrame,
      signal: activeTurn.controller.signal,
    });
    ctx.commandApprovalChannels.set(actualExecution.runId, {
      scope: admitted.admission.scope,
      sendFrame,
      signal: activeTurn.controller.signal,
    });
    notify(sendFrame, "runtime.session.stop.state", {
      snapshot: ctx.snapshotFor(
        current,
        ctx.profileCatalog,
        ctx.views,
        ctx.providers,
        connectionId,
        ctx.pendingApprovalSnapshot(connectionId),
        ctx.activeStopSnapshot(connectionId),
      ),
    });
    notify(sendFrame, "runtime.command.stop.state", {
      activeStop: ctx.activeStopSnapshot(connectionId) ?? null,
    });
    let outcome: ClientTurnDisplayResult | undefined;
    let backgroundWoken = false; // woken by agents that ended while the turn only waited for them
    let capturedText: string | undefined;
    const live = liveReply(ctx, admitted);
    const fallbackNote =
      standInProvider && resent
        ? resendNotice(resent.cause, resent.from, standInProvider.selection.model)
        : standInProvider && rolled
          ? `[SyPi warning] ${rolled.selection.model} is bypassed while the fallback stays; ${standInProvider.selection.model} answered.\n`
          : "";
    const warningPrefix =
      fallbackNote +
      (warmer?.note() ?? "") +
      contextWindowNotice(selectedProvider, ctx.requestTuning, ctx.accounts) +
      (admitted.customization?.warnings ?? [])
        .map((warning) => `[SyPi warning] ${warning}\n`)
        .join("");
    if (warningPrefix)
      notify(sendFrame, "runtime.session.progress", {
        identity: admitted.admission.scope.identity,
        submissionId: admitted.admission.scope.submissionId,
        profileId: admitted.execution.profileId,
        execution: actualExecution,
        text: warningPrefix,
      });
    const observed: {
      rejection?: SessionViewFailure;
      detail?: string;
      /** Status of the latest request that was refused, and whether any request got a reply. */
      status?: number;
      responded?: boolean;
    } = {};
    const turnSettings = contextSettings(
      admitted.admission.profile.profile.sections.context?.values ?? {},
    );
    const credentials = ctx.providers.map((item) => item.selection.apiKey);
    const redactText = (text: string): string => ctx.redactor.text("transcript", text);
    const peerOptions = {
      ...(ctx.options.pluginRoute ? { pluginDispatcher: ctx.options.pluginRoute.dispatcher } : {}),
      ...(mcpTools === undefined
        ? {}
        : {
            selectMcpTools: () => [
              ...mcpTools.filter((tool) => "plugin" in tool),
              ...consentMcpTools(
                mcpTools.filter((tool): tool is SelectedMcpTool => !("plugin" in tool)),
                {
                  execution: actualExecution,
                  scope: admitted.admission.scope,
                },
                grants,
                (target) =>
                  ctx.runTools.awaitingApproval(
                    actualExecution.runId,
                    (async () => {
                      const { signal } = activeTurn.controller;
                      if (signal.aborted) return false;
                      let resolveConsent!: (value: boolean) => void;
                      const promise = new Promise<boolean>((settle) => {
                        resolveConsent = settle;
                      });
                      ctx.pendingMcpApprovals.set(target.approvalId, { target, folder });
                      const abort = () => {
                        ctx.pendingMcpApprovals.delete(target.approvalId);
                        resolveConsent(false);
                      };
                      signal.addEventListener("abort", abort, { once: true });
                      ctx.approvalRecords.set(target.approvalId, {
                        scope: admitted.admission.scope,
                        session: current,
                        execution: actualExecution,
                        target: controlValue(target.target),
                        settle: (decision) => {
                          signal.removeEventListener("abort", abort);
                          ctx.pendingMcpApprovals.delete(target.approvalId);
                          resolveConsent(decision === "approved");
                        },
                      });
                      appendEvent(
                        current,
                        {
                          kind: "approval.waiting",
                          approvalId: target.approvalId,
                          submissionId: admitted.admission.scope.submissionId,
                          clientId: admitted.admission.scope.clientId,
                          execution: actualExecution,
                        },
                        ctx.fanout,
                      );
                      notify(ctx.fanout, "runtime.mcp.approval.pending", target.target);
                      ctx.publishQueue();
                      return await promise;
                    })(),
                  ),
                admitted.grantAuthority,
              ),
            ],
          }),
      recordContributors: (observation: ContributorObservation) =>
        ctx.contributorReceipts?.record(observation),
      recordUsage: await pricedUsage(ctx, selectedProvider, (observation: UsageObservation) => {
        ctx.usageReceipts?.record(observation);
        ctx.contextControl.reported(current.identity.sessionId, observation.call);
        const spent = packageSubmissions.get(admitted.admission.scope.submissionId)?.usage;
        if (spent) addCall(spent, neutralUsage(observation.call));
        if (admitted.admission.receipt.queue?.enqueue.child) {
          ctx.childUsage.record(
            current.identity.sessionId,
            `${observation.effectId}:${observation.resultSequence}`,
            neutralUsage(observation.call),
          );
          ctx.publishQueue();
        }
        const usage = neutralUsage(observation.call);
        // A subagent's run has no owner here: its calls are reported, and charged to no allowance.
        if (
          ctx.pluginOwners.has(JSON.stringify(observation.scope)) &&
          debitContinuationAllowance(admitted.admission.scope.identity, usage) === "unreported"
        )
          ctx.noteAllowance(
            admitted.admission.scope.identity,
            admitted.admission.profileId,
            "a model call reported no usage, so the continuation allowance ended; the turn stops at the profile limit",
          );
        ctx.pluginEvent(
          admitted,
          "model.usage",
          "completed",
          observation.effectId,
          observation.resultSequence,
          { modelId: selection.selection.model, ...usage },
        );
      }),
      journal: ctx.journal,
      workspaceDirectory: folder.workspace.directory,
      reportFailure: (failure: SessionViewFailure, detail: string, trace?: string) => {
        if (failure === "internal-error")
          ctx.reportFailure("a turn ended on an internal error", trace ?? detail);
        observed.rejection = failure;
        observed.detail = ctx.redactor.text("transcript", detail).slice(0, 400);
      },
      maxModelRequests: requestBudget(
        childSignal === undefined
          ? turnSettings.maxModelRequestsPerTurn
          : turnSettings.maxModelRequestsPerChild,
      ),
      publish: (result: ClientTurnDisplayResult) => {
        outcome = result;
        return true;
      },
      publishProgress: (progress: Parameters<typeof live.publish>[1]) => {
        capturedText = warningPrefix + progress.text;
        return live.publish(sendFrame, progress, capturedText);
      },
      publishUsage: (usage: ClientTurnUsage) =>
        notify(sendFrame, "runtime.session.usage", {
          identity: usage.identity,
          submissionId: usage.submissionId,
          execution: usage.execution,
          calls: usage.calls,
        }),
      fetcher: sharingUploadScope(
        selectedProvider.fetcher,
        (
          (permitted: typeof fetch): typeof fetch =>
          async (input, init) => {
            let reply: Response;
            try {
              reply = await keepaliveRun(ctx, sessionKey, warmer, () => permitted(input, init));
            } catch (error) {
              if (!activeTurn.controller.signal.aborted) {
                observed.detail = describeTransportFailure(error, credentials, redactText);
                if (connectionNeverMade(error)) observed.rejection = "provider-unreachable";
              }
              throw error;
            }
            if (reply.status === 401 || reply.status === 403)
              observed.rejection = "provider-unauthorized";
            else if (reply.status === 429) observed.rejection = "provider-rate-limited";
            if (reply.ok) {
              delete observed.detail;
              delete observed.status;
              observed.responded = true;
            } else {
              observed.status = reply.status;
              observed.detail = await describeRejection(reply, credentials, redactText);
            }
            return reply;
          }
        )(
          // The slot is taken outside the retries: the first-event timer must not run while queued.
          ctx.providerPermits.wrap(
            retryingFetch(selectedProvider, () => ctx.providerRetry, {
              stall: () => ctx.providerStall,
              oversizeBytes:
                selectedProvider.kind === "messages" ? turnSettings.maxRequestBytes : 0,
              onStall: (error) => {
                observed.detail = error.message;
              },
            }),
            providerSlots(
              admittedProfile.sections.pluginConfiguration.values["hostChildWork"],
              ctx.providerPermits.capacity,
              ctx.childParallel,
            ),
            selectedProvider.providerId,
          ),
        ),
      ),
      ...(selectedProvider.toolDescriptions === undefined
        ? {}
        : { toolDescriptions: selectedProvider.toolDescriptions }),
      ...(commandExecutor === undefined ? {} : { commandExecutor }),
      signal: activeTurn.controller.signal,
    };
    const releaseActivity = runToolsFor(ctx.journal)?.bind(
      admitted.admission.scope,
      (event) => {
        // A child's stated intent and running tool are what its progress shows while it runs.
        if (admitted.admission.receipt.queue?.enqueue.child) {
          if (event.kind === "run.intent") {
            ctx.childIntents.set(current.identity.sessionId, event.text);
            ctx.publishQueue();
          } else if (event.kind === "tool.started" || event.kind === "tool.finished") {
            const progress = ctx.childProgress.get(current.identity.sessionId);
            if (progress !== undefined) {
              if (event.kind === "tool.started") progress.tool = event.tool;
              else delete progress.tool;
            }
          }
        }
        return appendEvent(current, event, sendFrame);
      },
      (call) => {
        const { callId, outcome: done } = call;
        // Reads and searches are not journaled; plugins still hear that they completed.
        if (!call.journaled && (done === "completed" || done === "failed"))
          ctx.pluginEvent(
            admitted,
            done === "completed" ? "tool.completed" : "tool.failed",
            done,
            callId,
          );
        ctx.pluginEvent(
          admitted,
          "tool.finished",
          done === "completed" ? "completed" : done === "failed" ? "failed" : "cancelled",
          callId,
          undefined,
          undefined,
          undefined,
          {
            name: call.kind || "tool",
            outcome: done,
            durationMs: Math.max(0, Math.round(call.elapsedMs)),
            files: call.files,
            lines: call.lines,
          },
        );
      },
    );
    const editFormat = resolveEditFormat({
      model: selection.selection.model,
      profileId: admitted.execution.profileId,
      policy: ctx.editFormats,
    });
    setRunEditFormat(
      admitted.execution.runId,
      editFormat,
      ctx.editFormats?.readLineNumbers === true,
      ctx.editFormats,
    );
    const editDescription = editToolDescription(editFormat);
    const turnPeer = createRuntimeClientPeer({
      ...peerOptions,
      ...selection,
      toolDescriptions: Object.freeze({
        ...selectedProvider.toolDescriptions,
        ...(editDescription === undefined ? {} : { edit: editDescription }),
      }),
    });
    const root = admitted.admission.receipt.queue?.enqueue.child === undefined;
    const promptText =
      isRecord(prompt) && typeof prompt["text"] === "string" ? prompt["text"] : undefined;
    const resendInput = (status?: string) => ({
      status,
      observed,
      promptText,
      root,
      childSignal,
      submitted,
      turnRole,
      current,
      connectionId,
      captured,
      submissionKey,
      admitted,
      on: policy.on,
    });
    noteStop(admitted, ctx.views.loadSessionView(admitted.admission.scope.identity));
    const offer = resent ? undefined : promotionOffer(ctx, resendInput(), selectedProvider, policy);
    const releaseUnattended = listed
      ? registerUnattendedRun(actualExecution.runId, listed)
      : undefined;
    const releaseWatch = isUnattendedSubmission(admitted)
      ? watchUnattendedRun(
          actualExecution.runId,
          admitted.admission.scope.submissionId,
          isReadOnlySubmission(admitted) ? "read-only run" : "not pre-approved",
        )
      : undefined;
    try {
      if (root) {
        ctx.childFamilies.set(actualExecution.runId, {
          tools: mcpTools ?? [],
          approval: approvalSettingsForRequest,
          connectionId,
          clientId: clientOfRun(ctx, admitted.admission.scope),
          scope: runHostScope(ctx, admitted),
        });
        ctx.childWork.bind(admitted, [
          ...toolDefinitionsWithDescriptions(
            captureFileToolDescriptions(undefined, selection.selection.apiKey || "\0"),
            admitted.tools.write !== undefined,
            commandExecutor !== undefined,
            admitted.skillResources !== undefined,
            "openai",
          ).map((definition) => {
            const name = (definition as ControlObject)["name"];
            if (typeof name !== "string") throw new Error("builtin tool has no name");
            return { kind: "core" as const, id: name };
          }),
          ...(mcpTools ?? []).map((tool) => {
            if ("plugin" in tool)
              return {
                kind: "extension" as const,
                reference: {
                  registrationId: tool.plugin.registrationId,
                  expectedRevision: tool.plugin.registrationRevision,
                },
              };
            const name = tool.entry.descriptor["name"];
            if (typeof name !== "string") throw new Error("selected tool has no name");
            return { kind: "mcp" as const, selectionId: tool.alias, toolId: name };
          }),
        ]);
      }
      const delegation = ctx.packageDelegations.get(admitted.admission.scope.submissionId);
      const route = ctx.options.pluginRoute;
      if (delegation?.handoff && route) {
        await appendAdmittedUserMessage(ctx.journal, admitted);
        const result = await handoffTool({
          dispatcher: route.dispatcher,
          caller: delegation.caller,
          tool: delegation.handoff.tool,
          input: delegation.handoff.input,
          owner: {
            identity: admitted.admission.scope.identity,
            ...runHostScope(ctx, admitted),
            configRevision: admitted.execution.configRevision,
            submissionId: admitted.admission.scope.submissionId,
            clientId: admitted.admission.scope.clientId,
            admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
            permissionCeiling: route.permissions(runHostScope(ctx, admitted)),
          },
          runId: actualExecution.runId,
          signal: activeTurn.controller.signal,
        });
        const text = `[Tool ${delegation.handoff.tool}; untrusted result]\n${result}`;
        const conversationScope = {
          ...admitted.admission.scope,
          profileId: admitted.execution.profileId,
        };
        await ctx.journal.conversation.appendRecord({
          ...conversationScope,
          recordId: "delegated-handoff",
          kind: "assistant-message",
          content: { text },
          provider: {
            providerId: selectedProvider.kind ?? "responses",
            accountBindingId: selectedProvider.selection.accountId,
          },
        });
        if (!(await ctx.journal.conversation.completeSubmission(conversationScope)))
          throw new Error("Tool handoff could not complete");
        outcome = {
          identity: current.identity,
          clientId: admitted.admission.scope.clientId,
          submissionId: admitted.admission.scope.submissionId,
          profileId: admitted.execution.profileId,
          sequence: admitted.admission.sequence,
          status: "completed",
          text,
        };
      } else if (delegation) {
        await appendAdmittedUserMessage(ctx.journal, admitted);
        const offered = ctx.childWork.roles(actualExecution.runId, delegation.caller);
        const role = offered.roles.find(
          (entry) =>
            entry.roleId === delegation.roleId && entry.revision === delegation.roleRevision,
        );
        if (!role) throw new Error("Child role was not offered to this command");
        delegation.retirement = "unknown";
        const started = await ctx.childWork.start(
          {
            kind: "child.start",
            parentRunId: actualExecution.runId,
            expectedContextRevision: offered.contextRevision,
            delegationKey: admitted.admission.scope.submissionId,
            roleId: role.roleId,
            expectedRoleBindingRevision: role.revision,
            task: delegation.task,
            context: [],
          },
          delegation.caller,
          () => activeTurn.controller.signal.throwIfAborted(),
        );
        const child = await ctx.childWork.awaitChild(
          actualExecution.runId,
          started.child.execution.runId,
          delegation.caller,
          activeTurn.controller.signal,
        );
        if (child.outcome !== "completed" || !child.result)
          throw new Error("Delegated child did not complete");
        const disclosure = `Effective limits: ${JSON.stringify(offered.effectiveLimits)}. One level; parent joins; Stop cascades; no automatic resume.`;
        const text =
          `[Child ${role.label}; untrusted handoff]\n${disclosure}\n${child.result.text}`.slice(
            0,
            16384,
          );
        await ctx.childWork.handoff(
          {
            kind: "child.handoff",
            parentRunId: actualExecution.runId,
            childRunId: child.child.execution.runId,
            expectedContextRevision: offered.contextRevision,
            expectedResultRevision: child.result.revision,
            handoffKey: admitted.admission.scope.submissionId,
            summary: text,
          },
          delegation.caller,
          () => activeTurn.controller.signal.throwIfAborted(),
        );
        const conversationScope = {
          ...admitted.admission.scope,
          profileId: admitted.execution.profileId,
        };
        const childProvider = providerBindingForReferences(
          role.credentialReference,
          role.modelReference,
          ctx.providers,
        );
        if (!childProvider) throw new Error("Child provider binding is unavailable");
        await ctx.journal.conversation.appendRecord({
          ...conversationScope,
          recordId: "delegated-handoff",
          kind: "assistant-message",
          content: { text },
          provider: {
            providerId: childProvider.kind ?? "responses",
            accountBindingId: childProvider.selection.accountId,
          },
        });
        if (!(await ctx.journal.conversation.completeSubmission(conversationScope)))
          throw new Error("Delegated handoff could not complete");
        outcome = {
          identity: current.identity,
          clientId: admitted.admission.scope.clientId,
          submissionId: admitted.admission.scope.submissionId,
          profileId: admitted.execution.profileId,
          sequence: admitted.admission.sequence,
          status: "completed",
          text,
        };
      } else {
        await turnPeer.runAdmitted(admitted);
      }
      if (root) backgroundWoken = (await ctx.childWork.join(actualExecution.runId)) > 0;
    } catch (error) {
      // The run ended because it could not be saved; the person reads why once there is space.
      const full = isDiskFull(error) && (await closeUnknownOutcome(ctx.journal, admitted));
      if (!activeTurn.controller.signal.aborted)
        ctx.reportFailure("a turn ended on an internal error", error);
      if (full) observed.detail = "the disk was full";
      outcome = {
        identity: current.identity,
        clientId: admitted.admission.scope.clientId,
        submissionId: admitted.admission.scope.submissionId,
        profileId: admitted.admission.profileId,
        sequence: admitted.admission.sequence,
        status:
          ctx.packageDelegations.has(admitted.admission.scope.submissionId) &&
          activeTurn.controller.signal.aborted
            ? "stopped"
            : full
              ? "provider-failed"
              : "reconciliation-required",
      };
    } finally {
      live.stop();
      releaseActivity?.();
      releaseUnattended?.();
      releaseWatch?.();
      turnPeer.dispose();
      clearRunEditFormat(admitted.execution.runId);
      if (root) {
        ctx.childWork.stop(actualExecution.runId, !activeTurn.controller.signal.aborted);
        try {
          await ctx.childWork.join(actualExecution.runId);
          const delegation = ctx.packageDelegations.get(admitted.admission.scope.submissionId);
          if (delegation) {
            delegation.retirement = "quiescent";
            outcome = await endDelegation(ctx, admitted, actualExecution.runId, observed, outcome);
          }
        } catch {
          outcome = undefined;
        }
      }
      await stopSettled();
      ctx.approvalChannels.delete(actualExecution.runId);
      ctx.commandApprovalChannels.delete(actualExecution.runId);
      if (ctx.activeTurns.get(activeTurn.submissionId) === activeTurn)
        ctx.activeTurns.delete(activeTurn.submissionId);
      warmer?.release();
      notify(sendFrame, "runtime.command.stop.state", {
        activeStop: ctx.activeStopSnapshot(connectionId) ?? null,
      });
    }
    const result = outcome;
    const refusal = takeRequestRefusal(admitted);
    if (
      refusal !== undefined &&
      (result?.status === "context-unavailable" || result?.status === "provider-failed")
    ) {
      // A hook kept the request back: say who and why (redacted, within the saved-detail bound).
      observed.rejection = "request-refused";
      observed.detail = ctx.redactor.text("transcript", refusal).slice(0, 400);
    }
    const stopped = result?.status === "stopped";
    const cut = activeTurn.controller.signal.aborted && result?.status !== "completed";
    const interrupted = stopped || cut;
    if (observed.responded && !observed.rejection && !interrupted)
      Object.assign(observed, describeStreamFailure(result, credentials, redactText));
    const status = stopped
      ? "stopped"
      : interrupted
        ? "reconciliation-required"
        : observed.rejection === "provider-unreachable" && result?.status !== "completed"
          ? "provider-failed"
          : (result?.status ?? "reconciliation-required");
    const text =
      result?.status === "completed"
        ? warningPrefix + result.text
        : stopped
          ? (capturedText ?? "")
          : interrupted
            ? capturedText
            : undefined;
    const cause = resendCause(ctx, resendInput(status));
    const tried = new Set([
      ...(resent?.tried ?? []),
      ...(rolled ? [keyOf(rolled)] : []),
      keyOf(selectedProvider),
    ]);
    const routing = accountRouting(policy, ctx.providers, selectedProvider);
    const chain = modelChain(policy, rolled ?? selectedProvider);
    const nextRef =
      cause === "context-overflow"
        ? offer
        : cause && nextFallback({ ...policy, chain }, tried, routing.allows, routing.pool);
    const nextProvider =
      nextRef &&
      providerBindingForReferences(
        nextRef.credentialReference,
        nextRef.modelReference,
        ctx.providers,
      );
    if (cause && nextRef && nextProvider && promptText !== undefined) {
      const nextId = randomUUID();
      fallback.runs.set(sessionKey, {
        submissionId: nextId,
        // A promoted turn is one turn: the chosen model answers the next.
        policy: cause === "context-overflow" ? { ...policy, revert: "next-turn" } : policy,
        ref: nextRef,
        tried,
        from: resent?.from ?? (rolled ?? selectedProvider).selection.model,
        cause,
      });
      let accepted = false;
      try {
        const reply = await ctx.dispatchCore(
          encodeRpcRequest("client.session.submit", nextId, {
            sequenceId: nextId,
            selectionRevision: issueClientSelectionToken(
              ctx.trustedSelection(current, connectionId),
            ),
            payload: { text: promptText },
          }),
          "user",
          sendFrame,
          connectionId,
          true,
        );
        const parsed = reply && parseRpcEnvelope(reply);
        accepted = parsed !== undefined && parsed.kind === "response" && !("error" in parsed);
      } catch {
        // The turn stays failed, as if no chain were set.
      }
      if (accepted) {
        const said = `sent again on ${nextProvider.selection.model}`;
        observed.detail =
          observed.detail === undefined ? said : `${observed.detail.slice(0, 340)} · ${said}`;
      } else fallback.runs.delete(sessionKey);
    }
    if (resent && fallback.runs.get(sessionKey) === resent) fallback.runs.delete(sessionKey);
    if (status === "completed" && resent && rolled && policy.revert === "stay")
      fallback.holds.set(sessionKey, { primary: keyOf(rolled), ref: resent.ref });
    else if (heldRef && status !== "completed") fallback.holds.delete(sessionKey);
    const limit = ctx.contextControl.state(current.identity.sessionId)?.reason;
    Object.assign(observed, recordLimitFailure(status, limit));
    // A window that reads between the saved view and the next refresh must still find the turn's
    // rows, or it shows the reply ahead of the calls made before it.
    await ctx.refreshRunningWindow(current, true);
    const saved = await onceSpaceReturns(ctx.journal, current.identity.sessionId, () =>
      storeView(
        current,
        admitted,
        status,
        keptText(status, text, capturedText ?? ""),
        ctx.journal,
        ctx.views,
        observed.rejection,
        observed.detail,
      ),
    );
    await ctx.refreshAssistantWindow(current);
    ctx.finishTurn(
      current,
      admitted,
      actualExecution,
      interrupted ? "cancelled" : saved && status === "completed" ? "completed" : "failed",
      text,
      sendFrame,
      connectionId,
      interrupted && !stopped,
    );
    // A reply finished before Stop still counts as completed, but Stop asked for no more requests.
    if (saved && backgroundWoken && status === "completed" && !activeTurn.controller.signal.aborted)
      wakeForAgent(ctx, current, clientOfRun(ctx, admitted.admission.scope));
  }
  const packageSubmissions: RuntimeContext["packageSubmissions"] = new Map();
  ctx.packageSubmissions = packageSubmissions;
}

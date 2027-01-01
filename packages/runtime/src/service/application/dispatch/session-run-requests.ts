import { resolvePluginCustomization } from "../../../profiles/customization.ts";
import { admittedFallback } from "../../../sessions/provider-fallback.ts";
import { captureSelectedMcpTools } from "../../../agent/file-turn-core.ts";
import { selectHostTools } from "../../../host-tools/tools.ts";
import { runToolsFor } from "../../../agent/run-tools.ts";
import { MAX_PROJECTION_ENTRIES } from "../../../../../protocol/src/event-contract.ts";
import { parseRpcEnvelope } from "../../../../../protocol/src/rpc-envelope.ts";
import { isRecord } from "../../../../../protocol/src/value-guards.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../sessions/client-submit.ts";
import { resolveAttachments } from "../../../sessions/attachments.ts";
import type { GenerationLease } from "../../../plugins/generations.ts";
import { objectParams, rpcError, response, stopTarget, notify, identifier } from "../rpc-frames.ts";
import { sameExecution } from "../../../sessions/command-result.ts";
import { sameHistoryIdentity, pauseKey, appendEvent, executionOf } from "../session-state.ts";
import { CLIENT_ID } from "../runtime-state.ts";
import { providerBindingFor, providerBindingForReferences } from "../provider-binding.ts";
import { neverUsed, recordSessionCwd } from "../session-home.ts";
import { withSessionModel } from "../../../sessions/session-state.ts";
import type { RuntimeContext } from "../context.ts";
import { joinPrivate, knownTo } from "../private-work.ts";
import { ownersOf, type FolderOwners } from "../folder-owners.ts";
import { queuePolicyOf } from "../queue-folders.ts";
import { selectWithAcp } from "./acp-mcp-requests.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleSessionRunRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId, frame, sendFrame } = rpcRequest;
  const {
    startUserShell,
    activeTurns,
    serializeQueue,
    continueAfterStop,
    stopActiveTurn,
    snapshotFor,
    profileCatalog,
    views,
    providers,
    pendingApprovalSnapshot,
    activeStopSnapshot,
    packageDelegations,
    clientInstances,
    trustedSelection,
    commandApprovalOptionsFor,
    submitting,
    options,
    stateDirectory,
    userShell,
    queue,
    prepareQueuedPlugins,
    indexQueue,
    selectMcpTools,
    queuePauses,
    executeQueued,
    fanout,
    packageSubmissions,
    channelSubmissions,
    pluginOwners,
    pluginEvent,
    publishQueue,
    promoteQueue,
  } = ctx;
  switch (call.method) {
    case "client.session.shell": {
      const params = objectParams(call.params, ["command", "addToContext"]);
      if (
        !params ||
        typeof params["command"] !== "string" ||
        typeof params["addToContext"] !== "boolean"
      )
        return rpcError(call, -32602, "invalid shell command");
      return response(
        call,
        await startUserShell(connectionId, params["command"], params["addToContext"]),
      );
    }
    case "client.session.shell.stop": {
      const running = ctx.userShellRun;
      if (running === undefined || !knownTo(ctx, connectionId)(running.sessionId))
        return response(call, { status: "idle" });
      running.controller.abort();
      return response(call, { status: "stopping" });
    }
    case "client.session.stop":
    case "client.session.stopAndContinue": {
      const target = stopTarget(call.params);
      if (!target) return rpcError(call, -32602, "invalid stop target");
      const active = activeTurns.get(target.submissionId);
      if (
        !active ||
        !sameHistoryIdentity(active.identity, target.identity) ||
        !sameExecution(active.execution, target.execution)
      ) {
        return rpcError(call, -32008, "stale runtime execution");
      }
      const startedStopping = await serializeQueue(async () => {
        if (call.method === "client.session.stopAndContinue")
          continueAfterStop.add(JSON.stringify(active.identity) + active.submissionId);
        return stopActiveTurn(active);
      });
      if (startedStopping) {
        const activeSnapshot = snapshotFor(
          active.session,
          profileCatalog,
          views,
          providers,
          active.connectionId,
          pendingApprovalSnapshot(active.connectionId),
          activeStopSnapshot(active.connectionId),
        );
        notify(active.sendFrame, "runtime.session.stop.state", { snapshot: activeSnapshot });
        notify(active.sendFrame, "runtime.command.stop.state", {
          activeStop: activeStopSnapshot(active.connectionId) ?? null,
        });
        if (active.connectionId !== connectionId) {
          const callerSnapshot = snapshotFor(
            active.session,
            profileCatalog,
            views,
            providers,
            connectionId,
            pendingApprovalSnapshot(connectionId),
            activeStopSnapshot(connectionId),
          );
          notify(sendFrame, "runtime.session.stop.state", { snapshot: callerSnapshot });
          notify(sendFrame, "runtime.command.stop.state", {
            activeStop: activeStopSnapshot(connectionId) ?? null,
          });
        }
      }
      return response(call, { status: "pending", ...target });
    }
    case "client.session.submit": {
      if (providers.length === 0)
        return rpcError(call, -32012, "no model provider is configured; request was not admitted");
      const delegation = packageDelegations.get(
        isRecord(call.params) && typeof call.params["sequenceId"] === "string"
          ? call.params["sequenceId"]
          : "",
      );
      const current = delegation?.session ?? ctx.windowOf(connectionId).session;
      // Before the queue: waking may ask a person to approve a server's command, and the answer
      // takes the queue. A folder that cannot be opened is refused below.
      if (!delegation)
        await ownersOf(ctx, ctx.windowOf(connectionId).workspace || ctx.launchWorkspace).then(
          (owners) => owners.mcp.wake(current.profile.id, current.identity.sessionId),
          () => {},
        );
      return serializeQueue(async () => {
        const params = objectParams(call.params, ["sequenceId", "payload", "selectionRevision"]);
        const prior =
          params && identifier(params["sequenceId"])
            ? await ctx.journal.readSubmission({
                identity: current.identity,
                clientId: clientInstances.get(connectionId) ?? CLIENT_ID,
                submissionId: params["sequenceId"],
              })
            : undefined;
        // Work runs in the window's folder; a package's delegated work stays in the launch folder
        // until packages are hosted per folder.
        const workspace = ctx.windowOf(connectionId).workspace || ctx.launchWorkspace;
        let folder: FolderOwners;
        try {
          folder = await ownersOf(ctx, workspace);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return rpcError(call, -32012, `${reason}. Request was not admitted`);
        }
        const trusted = delegation?.selection ?? trustedSelection(current, connectionId);
        const approvalSettingsForRequest =
          delegation?.approvalSettings ?? commandApprovalOptionsFor(current.profile.id);
        if (!prior) {
          const policy = queuePolicyOf(ctx, workspace.identity);
          if (policy.mode === "single-controller" && policy.controller !== trusted.clientId)
            return rpcError(call, -32006, "only the selected queue controller may enqueue");
          if (
            current.projection.submissions.filter((entry) => entry.terminal === null).length >=
            MAX_PROJECTION_ENTRIES
          )
            return rpcError(call, -32006, "session lifecycle capacity is full");
        }
        if (
          !prior &&
          !delegation &&
          current.state.model !== undefined &&
          !providerBindingForReferences(
            current.state.model.credentialReference,
            current.state.model.modelReference,
            providers,
          )
        )
          return rpcError(
            call,
            -32012,
            "this session's model is no longer available because its account was removed; choose another model. Request was not admitted",
          );
        let untransferredLease: GenerationLease | undefined;
        let untransferredCustomization: (() => void) | undefined;
        const hosts = { profileId: current.profile.id, workspaceIdentity: workspace.identity };
        submitting.push(hosts);
        try {
          if (!prior) {
            // A window that just opened its folder may still be starting that folder's hosts; the
            // run's tools come from them.
            if (!delegation) await ctx.settleSessionHosts();
            try {
              const profile =
                delegation?.captured.profile.profile ??
                withSessionModel(
                  profileCatalog.resolve(connectionId, current.profile.id),
                  current.state.model,
                );
              const customization = resolvePluginCustomization(
                profile,
                options.pluginRoute?.dispatcher.discover({
                  profileId: current.profile.id,
                  workspaceIdentity: folder.workspace.identity,
                }) ?? [],
              );
              if (customization.provider && !providerBindingFor(profile, providers))
                throw new TypeError("selected provider binding is unavailable");
            } catch {
              return rpcError(
                call,
                -32012,
                "selected customization is unavailable; review profile selections before submitting",
              );
            }
          }
          const submit = createClientSubmitHandler({
            runtime: folder.files,
            trusted,
            ...(delegation
              ? { captured: delegation.captured }
              : {
                  // Not the whole selection: an MCP server that got ready meanwhile refuses nothing.
                  profileChanged: () =>
                    trustedSelection(current, connectionId).selectionRevision !==
                    trusted.selectionRevision,
                  resolveContext: async (attachments) => {
                    const files = await resolveAttachments(
                      folder.workspace.directory,
                      attachments,
                      (path, text) =>
                        runToolsFor(ctx.journal)?.hars.attach(
                          current.identity.sessionId,
                          path,
                          text,
                        ) ?? "HAR queries are unavailable",
                      await folder.addedRoots(),
                      stateDirectory,
                    );
                    if (!files.ok) return files;
                    const shell = userShell.pendingContext(current.identity.sessionId);
                    return {
                      ok: true,
                      blocks: [...files.blocks, ...shell.blocks],
                      markSent: shell.markSent,
                    };
                  },
                }),
          });
          // A session's home profile is fixed when it first admits work; later calls change nothing.
          if (!prior && !delegation) {
            await ctx.journal.recordSessionHome(current.identity, current.profile.id);
            await recordSessionCwd(
              ctx,
              current,
              // One that already holds messages was started by someone else, or before.
              ctx.runTools.addresses.privateConnections.has(connectionId) &&
                (await neverUsed(ctx, current.identity)),
              folder.workspace.directory,
            );
          }
          const admittedResult = await submit(frame);
          if (!admittedResult.response) return rpcError(call, -32602, "invalid session submission");
          const parsed = parseRpcEnvelope(admittedResult.response);
          if (parsed.kind !== "response" || "error" in parsed || !admittedResult.admitted)
            return admittedResult.response;
          const admitted = admittedResult.admitted;
          admittedFallback(
            ctx.modelFallback,
            admitted.admission,
            issueClientSelectionToken(trusted),
          );
          untransferredLease = admitted.admission.generationLease;
          const key = JSON.stringify(admitted.admission.scope);
          joinPrivate(ctx, admitted.execution.runId, current.identity.sessionId);
          if (!queue.has(key)) {
            const preparedPlugins = prepareQueuedPlugins(admitted, current);
            const releaseCustomization = preparedPlugins.release;
            untransferredCustomization = releaseCustomization;
            const receipt = await ctx.journal.readQueue(admitted.admission.scope);
            if (!receipt) throw new Error("queue admission receipt unavailable");
            indexQueue(receipt);
            const capturedMcpTools =
              selectMcpTools === undefined
                ? selectWithAcp(ctx, folder, admitted, receipt.enqueue.references)
                : captureSelectedMcpTools(
                    selectMcpTools(
                      Object.freeze({
                        execution: Object.freeze({ ...admitted.execution }),
                        scope: Object.freeze({
                          ...admitted.admission.scope,
                          identity: Object.freeze({ ...admitted.admission.scope.identity }),
                        }),
                      }),
                    ),
                    [],
                    [],
                  );
            const hostTools = selectHostTools(ctx.hostTools, connectionId, admitted.execution);
            const capturedTools = [
              ...(capturedMcpTools ?? []),
              ...hostTools,
              ...preparedPlugins.tools,
            ];
            queue.set(key, {
              profileId: current.profile.id,
              releaseCustomization,
              receipt,
              forget: () => folder.files.forget(admitted.admission.scope),
              resumeAfterStop:
                queuePauses.get(pauseKey(admitted.admission.scope.identity))?.reason ===
                  "stopped" && !delegation,
              ...(admitted.admission.generationLease
                ? { lease: admitted.admission.generationLease }
                : {}),
              run: () =>
                executeQueued(
                  current,
                  admitted,
                  connectionId,
                  approvalSettingsForRequest,
                  capturedTools,
                  packageDelegations.get(admitted.admission.scope.submissionId)?.signal,
                ).finally(() => {
                  packageSubmissions.get(admitted.admission.scope.submissionId)?.settle();
                  packageDelegations.get(admitted.admission.scope.submissionId)?.settle();
                  channelSubmissions.get(admitted.admission.scope.submissionId)?.();
                }),
            });
            untransferredLease = undefined;
            untransferredCustomization = undefined;
            if (ctx.pluginLifecycleActive) pluginOwners.set(key, admitted);
            pluginEvent(admitted, "run.admitted", "pending");
            pluginEvent(
              admitted,
              "message.admitted",
              "pending",
              admitted.admission.scope.submissionId,
            );
            appendEvent(
              current,
              {
                kind: "submission.accepted",
                submissionId: admitted.admission.scope.submissionId,
                clientId: admitted.admission.scope.clientId,
                disposition: "queued",
                execution: executionOf(admitted),
              },
              fanout,
            );
            publishQueue();
          }
          promoteQueue();
          return admittedResult.response;
        } catch {
          untransferredLease?.release();
          untransferredCustomization?.();
          return rpcError(
            call,
            -32009,
            "runtime could not complete the admitted request; inspect saved status before retrying",
          );
        } finally {
          submitting.splice(submitting.indexOf(hosts), 1);
        }
      });
    }
    default:
      return UNHANDLED;
  }
}

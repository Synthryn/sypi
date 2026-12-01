import { askContinuationConsent } from "../../continuation-consent.ts";
import { allowsUnattendedPackage, unattendedRunsOf } from "../../../profiles/unattended.ts";
import { takeRefusals } from "../../../sessions/unattended-refusals.ts";
import { resolveChildWork } from "../../../profiles/child-work.ts";
import { randomUUID } from "node:crypto";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../../../protocol/src/rpc-envelope.ts";
import { issueClientSelectionToken } from "../../../sessions/client-submit.ts";
import type { ContributionReference } from "../../../../../protocol/src/plugin-contribution-contract.ts";
import type { PluginHostJson } from "../../../../../protocol/src/plugin-host-contract.ts";
import {
  objectParamsWithOptional,
  identifier,
  isRecord,
  exactKeys,
  rpcError,
  digest,
  controlValue,
  notify,
  response,
} from "../rpc-frames.ts";
import { appendEvent } from "../session-state.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleCommandInvokeRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId, sendFrame } = rpcRequest;
  const {
    options,
    admitPluginConfig,
    skillSettingsStore,
    commandApprovalOptionsFor,
    workspaceIdentity,
    trustedSelection,
    clientInstances,
    packageSubmissions,
    activeTurns,
    stopActiveTurn,
    queue,
    dispatchCore,
    views,
    packageDelegations,
    runTools,
    consentPrompts,
    noteAllowance,
    activeDispatches,
    updateIdle,
  } = ctx;
  switch (call.method) {
    case "client.command.invoke": {
      const params = objectParamsWithOptional(
        call.params,
        [
          "attachmentId",
          "command",
          "submissionId",
          "profileId",
          "expectedConfigRevision",
          "arguments",
        ],
        ["interactive"],
      );
      const route = options.pluginRoute;
      if (
        !route ||
        !params ||
        (params["interactive"] !== undefined && params["interactive"] !== true) ||
        !identifier(params["attachmentId"]) ||
        !identifier(params["submissionId"]) ||
        !identifier(params["profileId"]) ||
        !identifier(params["expectedConfigRevision"]) ||
        !isRecord(params["command"]) ||
        !exactKeys(params["command"], ["registrationId", "expectedRevision"]) ||
        !identifier(params["command"]["registrationId"]) ||
        !identifier(params["command"]["expectedRevision"])
      )
        return rpcError(call, -32602, "invalid command admission");
      if (!route.authenticateAttachment(connectionId, params["attachmentId"], ctx.session.identity))
        return rpcError(call, -32001, "attachment is not authorized");
      const captured = admitPluginConfig(connectionId, params["profileId"]);
      if (captured.status !== "admitted" || ctx.session.profile.id !== params["profileId"])
        return rpcError(call, -32008, "profile changed");
      const commandSkillSettings = skillSettingsStore.read();
      const commandApprovalSettings = commandApprovalOptionsFor(ctx.session.profile.id);
      const configRevision = `sha256:${digest(
        JSON.stringify([
          params["profileId"],
          captured.snapshot.revisions,
          captured.snapshot.profile.sections,
          commandSkillSettings.revision,
          workspaceIdentity,
        ]),
      )}`;
      if (params["expectedConfigRevision"] !== configRevision)
        return rpcError(call, -32008, "configuration changed");
      const commandSession = ctx.session;
      const commandSelection = trustedSelection(commandSession, connectionId);
      const dispatched = route.dispatcher.invoke(
        params["command"] as unknown as ContributionReference,
        params["arguments"] as PluginHostJson,
        {
          identity: ctx.session.identity,
          clientId: clientInstances.get(connectionId) ?? connectionId,
          submissionId: params["submissionId"],
          profileId: params["profileId"],
          configRevision,
          admittedConfig: controlValue(captured.snapshot) as PluginHostJson,
          permissionCeiling: route.permissions(captured.snapshot.profile),
        },
        async (text, signal, instance, scope, role) => {
          if (
            signal.aborted ||
            ctx.session !== commandSession ||
            issueClientSelectionToken(trustedSelection(ctx.session, connectionId)) !==
              issueClientSelectionToken(commandSelection)
          )
            throw new Error("Package submission is no longer current");
          const submissionId = randomUUID();
          let settled!: () => void;
          const completed = new Promise<void>((finish) => {
            settled = finish;
          });
          packageSubmissions.set(submissionId, {
            ...(role === undefined ? {} : { role }),
            settle: settled,
            owner: {
              operationId: scope.operationId,
              execution: {
                profileId: scope.profileId,
                runId: scope.runId,
                generation: scope.generation,
                configRevision: scope.configRevision,
              },
            },
          });
          const cancel = () => {
            void (async () => {
              const active = activeTurns.get(submissionId);
              if (active) {
                await stopActiveTurn(active);
                return;
              }
              const entry = [...queue.values()].find(
                ({ receipt }) => receipt.scope.submissionId === submissionId,
              );
              if (entry) {
                await dispatchCore(
                  encodeRpcRequest("client.queue.remove", randomUUID(), {
                    scope: controlValue(entry.receipt.scope),
                    expectedVersion: entry.receipt.version,
                  }),
                  "user",
                  sendFrame,
                  connectionId,
                );
              }
              settled();
            })().catch(settled);
          };
          try {
            const submitted = await dispatchCore(
              encodeRpcRequest("client.session.submit", submissionId, {
                sequenceId: submissionId,
                selectionRevision: issueClientSelectionToken(
                  trustedSelection(ctx.session, connectionId),
                ),
                payload: {
                  text: `[Package ${instance.package.origin}/${instance.package.id}]\n${text}`,
                  // A wake runs with nobody there; it is unattended only for a package the person
                  // listed in the profile, and every other wake stays read-only.
                  admission:
                    connectionId.startsWith("runtime-wake-") &&
                    allowsUnattendedPackage(
                      unattendedRunsOf(
                        captured.snapshot.profile.sections.pluginConfiguration.values[
                          "hostUnattended"
                        ],
                      ),
                      instance.package.origin,
                      instance.package.id,
                    )
                      ? "unattended"
                      : "read-only",
                },
              }),
              "user",
              sendFrame,
              connectionId,
            );
            const result = submitted && parseRpcEnvelope(submitted);
            if (!result || result.kind !== "response" || "error" in result)
              throw new Error("Package model submission was refused");
            signal.addEventListener("abort", cancel, { once: true });
            if (signal.aborted) cancel();
            await completed;
            if (
              signal.aborted ||
              views.readSessionView(
                commandSession.identity,
                commandSelection.clientId,
                submissionId,
              )?.status !== "completed"
            )
              throw new Error("Package model submission did not complete");
            const saved = await ctx.journal.conversation.readLatestAssistantText({
              identity: commandSession.identity,
              clientId: commandSelection.clientId,
              submissionId,
              profileId: instance.profileId,
            });
            // What the run was refused is part of its result, not left to the model to mention.
            const refused = takeRefusals(submissionId);
            if (!saved && refused.length === 0)
              throw new Error("Package model submission produced no assistant text");
            return [...refused, saved ?? ""].join("\n\n").trim();
          } finally {
            takeRefusals(submissionId);
            signal.removeEventListener("abort", cancel);
            packageSubmissions.delete(submissionId);
          }
        },
        async (request, signal, instance, contributionId) => {
          const selection = commandSelection;
          if (signal.aborted || selection.execution.profileId !== instance.profileId)
            return { value: null, completed: false, retirement: "quiescent" };
          const handoff = "tool" in request ? request : undefined;
          const roleId = handoff ? "" : (request as { roleId: string }).roleId;
          const task = handoff
            ? `[Package ${instance.package.origin}/${instance.package.id}; ${handoff.tool}]\n${JSON.stringify(handoff.input)}`.slice(
                0,
                16384,
              )
            : (request as { task: string }).task;
          const roles = resolveChildWork(
            captured.snapshot.profile.sections.pluginConfiguration.values["hostChildWork"],
          ).roles;
          const role = handoff
            ? { revision: "" }
            : roles.find(
                (candidate) =>
                  candidate.roleId === roleId &&
                  candidate.origin === instance.package.origin &&
                  candidate.packageId === instance.package.id &&
                  candidate.contributionId === contributionId,
              );
          if (!role) return { value: null, completed: false, retirement: "quiescent" };
          const submissionId = randomUUID();
          let settle!: () => void;
          const completed = new Promise<void>((finish) => {
            settle = finish;
          });
          packageDelegations.set(submissionId, {
            roleId,
            roleRevision: role.revision,
            session: commandSession,
            selection,
            captured: { profile: captured.snapshot, skillSettings: commandSkillSettings },
            approvalSettings: commandApprovalSettings,
            // A handed-off run lives by its own Stop, not by the command's effect ending.
            signal: handoff ? new AbortController().signal : signal,
            task,
            ...(handoff ? { handoff: { tool: handoff.tool, input: handoff.input } } : {}),
            retirement: "quiescent",
            settle,
            caller: {
              origin: instance.package.origin,
              packageId: instance.package.id,
              contributionId,
            },
          });
          const cancel = () => {
            void (async () => {
              const active = activeTurns.get(submissionId);
              if (active) {
                await stopActiveTurn(active);
                return;
              }
              const entry = [...queue.values()].find(
                ({ receipt }) => receipt.scope.submissionId === submissionId,
              );
              if (entry) {
                const removed = await dispatchCore(
                  encodeRpcRequest("client.queue.remove", randomUUID(), {
                    scope: controlValue(entry.receipt.scope),
                    expectedVersion: entry.receipt.version,
                  }),
                  "user",
                  sendFrame,
                  connectionId,
                );
                const result = removed && parseRpcEnvelope(removed);
                if (result && result.kind === "response" && !("error" in result)) settle();
              }
            })().catch(settle);
          };
          let detached = false;
          try {
            const submitted = await dispatchCore(
              encodeRpcRequest("client.session.submit", submissionId, {
                sequenceId: submissionId,
                selectionRevision: issueClientSelectionToken(selection),
                payload: {
                  text: handoff
                    ? task
                    : `[Package ${instance.package.origin}/${instance.package.id}; delegate ${roleId}]\n${task}`,
                },
              }),
              "user",
              sendFrame,
              connectionId,
            );
            const result = submitted && parseRpcEnvelope(submitted);
            if (!result || result.kind !== "response" || "error" in result)
              throw new Error("Delegation admission was refused");
            if (handoff) {
              // The run outlives the command: Stop on the run, not the command ending, cancels it.
              detached = true;
              void completed.finally(() => packageDelegations.delete(submissionId));
              return { value: { status: "started" }, completed: true, retirement: "quiescent" };
            }
            signal.addEventListener("abort", cancel, { once: true });
            if (signal.aborted) cancel();
            await completed;
            const view = views.readSessionView(
              commandSession.identity,
              selection.clientId,
              submissionId,
            );
            return {
              value: { text: view?.text ?? "" },
              completed: !signal.aborted && view?.status === "completed",
              retirement: packageDelegations.get(submissionId)?.retirement ?? "unknown",
            };
          } catch {
            return {
              value: null,
              completed: false,
              retirement: packageDelegations.get(submissionId)?.retirement ?? "unknown",
            };
          } finally {
            signal.removeEventListener("abort", cancel);
            if (!detached) packageDelegations.delete(submissionId);
          }
        },
      );
      const outcome = (fields: Record<string, unknown>): void => {
        try {
          notify(sendFrame, "runtime.command.outcome", {
            operationId: dispatched.operationId,
            invocationId: dispatched.invocationId,
            ...fields,
          });
        } catch {
          // The caller left or the answer cannot be encoded: the command's effects stand.
        }
      };
      const completion = dispatched.completed.then(
        async (result) => {
          let continuation: string | undefined;
          if (result.status === "completed") {
            // The host never arms from this answer: a request goes to the person as a prompt, and
            // the outcome (which the client waits for before anything else starts) follows the answer.
            continuation = await askContinuationConsent({
              scope: {
                identity: commandSession.identity,
                clientId: clientInstances.get(connectionId) ?? connectionId,
                submissionId: params["submissionId"] as string,
              },
              profileId: params["profileId"] as string,
              from: dispatched.package,
              answer: result.output,
              interactive:
                params["interactive"] === true && !connectionId.startsWith("runtime-wake-"),
              holdsCapability:
                route.holds?.(params["profileId"] as string, dispatched.package, "run.continue") ??
                false,
              asks: runTools.asks,
              prompts: consentPrompts,
              sink: (event) => {
                try {
                  appendEvent(commandSession, event, sendFrame);
                } catch {
                  // The prompt also reaches a client that attaches later, through the snapshot.
                }
              },
              note: (text) =>
                noteAllowance(commandSession.identity, params["profileId"] as string, text),
            });
          }
          const output = result.output === undefined ? undefined : JSON.stringify(result.output);
          outcome({
            status: result.status,
            ...(result.reason === undefined ? {} : { reason: result.reason.slice(0, 512) }),
            // The package's own answer, when small enough to be worth carrying.
            ...(output === undefined || output.length > 4096 ? {} : { output }),
            // What the person decided about a request to keep working, when the command made one.
            ...(continuation === undefined || continuation === "none" ? {} : { continuation }),
          });
          return undefined;
        },
        (error: unknown) =>
          outcome({
            status: "failed",
            reason: (error instanceof Error ? error.message : String(error)).slice(0, 512),
          }),
      );
      activeDispatches.add(completion);
      void completion.finally(() => {
        activeDispatches.delete(completion);
        updateIdle();
      });
      return response(call, {
        operationId: dispatched.operationId,
        invocationId: dispatched.invocationId,
        status: dispatched.status,
      });
    }
    default:
      return UNHANDLED;
  }
}

import { askContinuationConsent } from "../../continuation-consent.ts";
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
import { packageDelegator, packageSubmitter, type InvokeEnv } from "./command-invoke-callbacks.ts";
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
    trustedSelection,
    clientInstances,
    runTools,
    consentPrompts,
    noteAllowance,
    activeDispatches,
    updateIdle,
    fanout,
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
      const commandSession = ctx.windowOf(connectionId).session;
      if (
        !route.authenticateAttachment(connectionId, params["attachmentId"], commandSession.identity)
      )
        return rpcError(call, -32001, "attachment is not authorized");
      const captured = admitPluginConfig(connectionId, params["profileId"]);
      if (captured.status !== "admitted" || commandSession.profile.id !== params["profileId"])
        return rpcError(call, -32008, "profile changed");
      const commandSkillSettings = skillSettingsStore.read();
      const commandApprovalSettings = commandApprovalOptionsFor(commandSession.profile.id);
      const scope = {
        profileId: params["profileId"],
        workspaceIdentity: ctx.workspaceOf(connectionId).identity,
      };
      const configRevision = `sha256:${digest(
        JSON.stringify([
          params["profileId"],
          captured.snapshot.revisions,
          captured.snapshot.profile.sections,
          commandSkillSettings.revision,
          scope.workspaceIdentity,
        ]),
      )}`;
      if (params["expectedConfigRevision"] !== configRevision)
        return rpcError(call, -32008, "configuration changed");
      const commandSelection = trustedSelection(commandSession, connectionId);
      const env: InvokeEnv = {
        ctx,
        connectionId,
        sendFrame,
        captured,
        commandSession,
        commandSelection,
        commandSkillSettings,
        commandApprovalSettings,
      };
      const dispatched = route.dispatcher.invoke(
        params["command"] as unknown as ContributionReference,
        params["arguments"] as PluginHostJson,
        {
          identity: commandSession.identity,
          clientId: clientInstances.get(connectionId) ?? connectionId,
          submissionId: params["submissionId"],
          ...scope,
          configRevision,
          admittedConfig: controlValue(captured.snapshot) as PluginHostJson,
          permissionCeiling: route.permissions(scope),
        },
        packageSubmitter(env),
        packageDelegator(env),
      );
      const outcome = (fields: Record<string, unknown>): void => {
        try {
          // The request's own channel closes with its reply, before the command ends: the connection's notice channel outlives it.
          notify(
            (frame) => ctx.savedNoticeChannels.get(connectionId)?.(frame) ?? false,
            "runtime.command.outcome",
            {
              operationId: dispatched.operationId,
              invocationId: dispatched.invocationId,
              ...fields,
            },
          );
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
              holdsCapability: route.holds?.(scope, dispatched.package, "run.continue") ?? false,
              asks: runTools.asks,
              prompts: consentPrompts,
              sink: (event) => {
                try {
                  // The request has its reply by now, so the prompt goes out on the session channels.
                  appendEvent(commandSession, event, fanout);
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

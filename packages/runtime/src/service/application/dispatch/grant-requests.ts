import {
  validateGrantSelector,
  type GrantSelector,
  type GrantScope,
} from "../../../permissions/grants.ts";
import { randomUUID } from "node:crypto";
import { objectParams, rpcError, response, notify, identifier, digest } from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleGrantRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId, sendFrame } = rpcRequest;
  const profileId = ctx.windowOf(connectionId).session.profile.id;
  const {
    activeStopSnapshot,
    commandApprovalSettingsSnapshot,
    pendingCommandApprovalSnapshot,
    commandModes,
    profileCatalog,
    workspaceIdentity,
    legacyProfileId,
    commandExecution,
    grantService,
    fanout,
    serializeQueue,
    pendingCommandApprovals,
    approvalRecords,
    commitApproval,
    fileGrantIds,
    revokedFileGrantIds,
    pendingApprovals,
    fileApprovalCeiling,
  } = ctx;
  switch (call.method) {
    case "client.command.state.get": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      const activeStop = activeStopSnapshot();
      return response(call, {
        settings: commandApprovalSettingsSnapshot(profileId),
        ...(pendingCommandApprovalSnapshot() === undefined
          ? {}
          : { pendingApproval: pendingCommandApprovalSnapshot() }),
        ...(activeStop === undefined ? {} : { activeStop }),
      });
    }
    case "client.command.approval.mode.set": {
      const params = objectParams(call.params, ["mode"]);
      const mode = params?.["mode"];
      if (!params || (mode !== "always-ask" && mode !== "auto-approve" && mode !== "approve-all")) {
        return rpcError(call, -32602, "invalid command approval mode");
      }
      await ctx.journal.grants.setMode(profileId, mode);
      commandModes.set(profileId, mode);
      const settings = commandApprovalSettingsSnapshot(profileId);
      notify(sendFrame, "runtime.command.settings.changed", { settings });
      return response(call, { settings });
    }
    case "client.command.grant.migrate": {
      const params = objectParams(call.params, [
        "profileId",
        "sourceId",
        "selector",
        "scope",
        "incarnation",
        "expectedEpoch",
        "highRiskConfirmed",
      ]);
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["sourceId"]) ||
        !identifier(params["incarnation"]) ||
        !Number.isSafeInteger(params["expectedEpoch"]) ||
        typeof params["highRiskConfirmed"] !== "boolean"
      )
        return rpcError(call, -32602, "invalid legacy migration selection");
      const profile = profileCatalog.loadProfile(params["profileId"]);
      if (profile?.status !== "available") return rpcError(call, -32004, "profile is unavailable");
      const selector = params["selector"] as GrantSelector;
      const scope = params["scope"] as GrantScope;
      try {
        validateGrantSelector(selector, scope);
        if (
          selector.family !== "command" ||
          (scope.kind === "workspace" && scope.workspaceId !== workspaceIdentity) ||
          ((scope.kind === "all-workspaces" || selector.mode !== "exact") &&
            !params["highRiskConfirmed"])
        )
          throw new Error("migration selector or risk changed");
        const approvalId = randomUUID();
        await ctx.journal.grants.migrate({
          legacyProfileId,
          sourceId: params["sourceId"],
          choice: scope.kind,
          createdAt: new Date().toISOString(),
          offer: {
            approvalId,
            consentId: randomUUID(),
            profileId: params["profileId"],
            workspaceId: workspaceIdentity,
            incarnation: params["incarnation"],
            expectedEpoch: params["expectedEpoch"] as number,
            userOrigin: "private-local-user-settings",
            executionId: approvalId,
            configRevision: profile.definition.revision,
            operationDigest: digest(JSON.stringify(selector)),
            riskRevision: approvalId,
            scope,
            selector,
            grantId: randomUUID(),
            highRiskConfirmed: params["highRiskConfirmed"],
          },
        });
        commandExecution.revokeGrant(params["sourceId"]);
        const authority = await grantService.read(params["profileId"]);
        notify(fanout, "runtime.grants.changed", {
          profileId: params["profileId"],
          ...authority,
        });
        return response(call, { profileId: params["profileId"], ...authority });
      } catch {
        return rpcError(call, -32007, "legacy migration changed or could not commit");
      }
    }
    case "client.command.grant.revoke": {
      const params = objectParams(call.params, ["grantId"]);
      const grantId = params?.["grantId"];
      if (!params || !identifier(grantId)) {
        return rpcError(call, -32602, "invalid command grant identity");
      }
      const before = commandApprovalSettingsSnapshot(profileId);
      const grant = before.grants.find((candidate) => candidate.id === grantId);
      if (!grant) return rpcError(call, -32004, "command grant is unavailable");
      if (!grant.revoked) commandExecution.revokeGrant(grantId);
      const source = (await ctx.journal.grants.read(legacyProfileId)).legacySources.find(
        (candidate) => candidate.sourceId === grantId,
      );
      if (source?.status === "configured")
        await ctx.journal.grants.recordLegacy(legacyProfileId, { ...source, status: "revoked" });
      await serializeQueue(async () => {
        for (const [approvalId, pending] of pendingCommandApprovals) {
          if (pending.request.grantId !== grantId) continue;
          const entry = approvalRecords.get(approvalId);
          if (entry) await commitApproval(approvalId, entry.target, "denied");
        }
      });
      const settings = commandApprovalSettingsSnapshot(profileId);
      notify(sendFrame, "runtime.command.settings.changed", { settings });
      return response(call, { revoked: true, settings });
    }
    case "client.file.grant.revoke": {
      const params = objectParams(call.params, ["grantId"]);
      const grantId = params?.["grantId"];
      if (!params || !identifier(grantId))
        return rpcError(call, -32602, "invalid file grant identity");
      if (!fileGrantIds.has(grantId)) return rpcError(call, -32004, "file grant is unavailable");
      revokedFileGrantIds.add(grantId);
      await serializeQueue(async () => {
        for (const [approvalId, pending] of pendingApprovals) {
          const target = pending.request.target;
          if (fileApprovalCeiling(target, pending.request.operation, pending.folder) !== grantId)
            continue;
          const entry = approvalRecords.get(approvalId);
          if (entry) await commitApproval(approvalId, entry.target, "denied");
        }
      });
      return response(call, { revoked: true });
    }
    default:
      return UNHANDLED;
  }
}

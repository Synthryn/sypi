import { isRecord } from "../../../../../protocol/src/value-guards.ts";
import { GRANT_ROUTES } from "../../grants.ts";
import { rpcError, objectParams, controlValue, response } from "../rpc-frames.ts";
import { commandApprovalTarget, encodeApprovalBinding } from "../approval-encoding.ts";
import { sessionCommandKey } from "../consent.ts";
import type { RuntimeContext } from "../context.ts";
import { ownersOf } from "../folder-owners.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleApprovalRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, principal, connectionId } = rpcRequest;
  const {
    serializeQueue,
    pendingCommandApprovals,
    commandConsentActions,
    commandConsentSessions,
    approvalRecords,
    committedApprovals,
    commitApproval,
    grantRoutes,
    sessionCommandGrants,
    pendingApprovals,
    approvalReviews,
  } = ctx;

  if (call.method === "client.approval.note") {
    if (principal !== "user") return rpcError(call, -32001, "user principal required");
    const params = objectParams(call.params, ["approvalId", "note"]);
    const id = params?.["approvalId"];
    const note = params?.["note"];
    if (
      typeof id !== "string" ||
      typeof note !== "string" ||
      note.length > 2000 ||
      !pendingCommandApprovals.has(id)
    )
      return rpcError(call, -32602, "that command approval is not waiting");
    ctx.commandDenialNotes.set(id, note.trim());
    return response(call, { approvalId: id });
  }
  if (call.method === "client.command.approval.session") {
    if (principal !== "user") return rpcError(call, -32001, "user principal required");
    return serializeQueue(async () => {
      const params = objectParams(call.params, [
        "target",
        "offerId",
        "revision",
        "expectedEpoch",
        "highRiskConfirmed",
      ]);
      const target = params && commandApprovalTarget(params["target"]);
      const pending = target && pendingCommandApprovals.get(target.approvalId);
      const action = target && commandConsentActions.get(target.approvalId);
      const owner = target && approvalRecords.get(target.approvalId);
      const sessionId = target && commandConsentSessions.get(target.approvalId);
      if (!params || !pending || !action || !owner)
        return rpcError(call, -32602, "that command approval is not waiting");
      // Opaque (redacted or truncated) arguments cannot be named exactly, so they never persist.
      if (
        !sessionId ||
        pending.isolatedRoot !== undefined ||
        pending.request.action["redacted"] ||
        pending.request.action["truncated"]
      )
        return rpcError(call, -32007, "this command cannot be allowed for the session");
      try {
        const committed = committedApprovals.has(target.approvalId);
        if (committed) await commitApproval(target.approvalId, controlValue(target), "approved");
        const decided = committed
          ? { approvalId: target.approvalId, decision: "allow-once" }
          : await grantRoutes("client.command.approval.decide", {
              ...params,
              decision: "allow-once",
            });
        sessionCommandGrants.add(sessionCommandKey(sessionId, action));
        return response(call, decided);
      } catch {
        return rpcError(call, -32007, "command approval decision conflicts or could not commit");
      }
    });
  }
  if (call.method === "client.approval.review") {
    return serializeQueue(async () => {
      const params = objectParams(call.params, ["approval", "selection"]);
      const target = params && encodeApprovalBinding(params["approval"]);
      const pending = target && pendingApprovals.get(target.approvalId);
      const entry = target && approvalRecords.get(target.approvalId);
      if (
        !params ||
        !target ||
        !pending ||
        !entry ||
        entry.receipt !== undefined ||
        JSON.stringify(entry.target) !== JSON.stringify(controlValue(target))
      )
        return rpcError(call, -32602, "that approval is not waiting");
      const outcome = approvalReviews.select({
        approvalId: target.approvalId,
        target: pending.request.target,
        replacementDigest: target.replacementDigest,
        masked: target.preview?.masked ?? [],
        selection: params["selection"],
      });
      return outcome.status === "kept"
        ? response(call, { digest: outcome.digest, review: outcome.review })
        : rpcError(call, -32602, outcome.reason);
    });
  }
  if (Object.hasOwn(GRANT_ROUTES, call.method)) {
    if (principal !== "user") return rpcError(call, -32001, "user principal required");
    return serializeQueue(async () => {
      try {
        let routed = call.params;
        if (call.method === "client.approval.decide" && isRecord(call.params)) {
          // The digest of a hunk selection travels with the decision and is not a grant field.
          const { selectionDigest, ...rest } = call.params;
          const named = call.params["approval"];
          const id = isRecord(named) ? named["approvalId"] : undefined;
          if (
            typeof id !== "string" ||
            !approvalReviews.admit(id, call.params["decision"], selectionDigest)
          )
            return rpcError(call, -32007, "approval decision conflicts or could not commit");
          routed = rest;
        }
        if (
          call.method === "client.approval.decide" ||
          call.method === "client.command.approval.decide"
        ) {
          const command = call.method === "client.command.approval.decide";
          const params = objectParams(routed, [command ? "target" : "approval", "decision"]);
          const target =
            params &&
            (command
              ? commandApprovalTarget(params["target"])
              : encodeApprovalBinding(params["approval"]));
          if (
            target &&
            (params?.["decision"] === "allow-once" || params?.["decision"] === "deny") &&
            committedApprovals.has(target.approvalId)
          ) {
            await commitApproval(
              target.approvalId,
              controlValue(target),
              params["decision"] === "deny" ? "denied" : "approved",
            );
            return response(call, {
              approvalId: target.approvalId,
              decision: params["decision"],
            });
          }
        }
        return response(
          call,
          call.method === "client.profile.grants.list"
            ? await grantRoutes(
                call.method,
                routed,
                (await ownersOf(ctx, ctx.workspaceOf(connectionId))).grants,
              )
            : await grantRoutes(call.method, routed),
        );
      } catch {
        return rpcError(
          call,
          -32007,
          call.method === "client.approval.decide"
            ? "approval decision conflicts or could not commit"
            : call.method === "client.command.approval.decide"
              ? "command approval decision conflicts or could not commit"
              : "consent identity changed or could not commit",
        );
      }
    });
  }
  return UNHANDLED;
}

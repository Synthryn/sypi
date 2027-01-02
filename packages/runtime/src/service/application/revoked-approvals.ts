import type { JournalApprovalReceipt } from "../../storage/journal.ts";
import type { GrantRecord } from "../../permissions/grants.ts";
import type { RuntimeContext } from "./context.ts";
import { notify } from "./rpc-frames.ts";
import { appendEvent } from "./session-state.ts";

type ApprovalRecord =
  RuntimeContext["approvalRecords"] extends Map<string, infer Entry> ? Entry : never;

/** Hands a decision to what waits for it, and tells plugins, channels and windows. */
export function announceDecision(
  ctx: RuntimeContext,
  entry: ApprovalRecord,
  decided: Pick<JournalApprovalReceipt, "scope" | "approvalId" | "decision">,
): void {
  const { approvalId, decision } = decided;
  appendEvent(
    entry.session,
    {
      kind: "approval.resolved",
      approvalId,
      submissionId: entry.scope.submissionId,
      clientId: entry.scope.clientId,
      execution: entry.execution,
      decision,
    },
    ctx.fanout,
  );
  const owner = ctx.pluginOwners.get(JSON.stringify(entry.scope));
  if (owner)
    ctx.pluginEvent(
      owner,
      "approval.resolved",
      decision === "approved" ? "completed" : "cancelled",
      approvalId,
    );
  entry.settle(decision);
  ctx.managedPlugins?.channels?.approvalSettled(approvalId);
  notify(ctx.fanout, "runtime.approval.resolved", decided);
  ctx.publishQueue();
}

/**
 * Denies what waits in a profile one of whose permissions is being revoked, and stops its turns.
 * Resolves once every denial is saved and told, and never rejects. Call it inside `serializeQueue`:
 * no answer can then come between the denials.
 */
export function denyRevoked(
  ctx: RuntimeContext,
  profileId: string,
  family: GrantRecord["family"],
): Promise<void> {
  for (const pending of ctx.pendingPluginApprovals.values())
    if (pending.target.execution.profileId === profileId) pending.settle(false);
  // Sent to the journal before the turns are stopped: it takes no decision for a turn that ended.
  const denials = [...ctx.approvalRecords]
    .filter(([, entry]) => !entry.receipt && entry.execution.profileId === profileId)
    .map(async ([approvalId, entry]) => {
      try {
        await ctx.commitApproval(approvalId, entry.target, "denied");
      } catch (error) {
        ctx.reportFailure("the denial of a revoked permission's approval was not saved", error);
        ctx.approvalRecords.delete(approvalId);
        announceDecision(ctx, entry, { scope: entry.scope, approvalId, decision: "denied" });
      }
    });
  for (const active of ctx.activeTurns.values())
    if (active.execution.profileId === profileId) active.controller.abort();
  // No time limit ends a stdio server started under a command grant, so revoking one stops them.
  if (family === "command") for (const mcp of ctx.folderMcp.values()) mcp.stopStdio(profileId);
  return Promise.all(denials).then(() => undefined);
}

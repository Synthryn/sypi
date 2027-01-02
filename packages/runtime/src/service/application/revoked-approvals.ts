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

/** Waits while a decision on the approval is being saved; one that cannot be saved leaves it open. */
export async function decisionSaved(entry: ApprovalRecord): Promise<void> {
  while (entry.saving) await entry.saving.catch(() => undefined);
}

/**
 * Ends an approval nobody answered. One that has a decision, or whose decision is being saved,
 * keeps it, an Allow too: its turn is stopped, so what was allowed does not run.
 */
export async function closeApproval(
  ctx: RuntimeContext,
  approvalId: string,
  entry: ApprovalRecord,
  decision: "denied" | "cancelled",
): Promise<void> {
  // With none being saved this one is sent at once, before whatever the caller stops next.
  if (entry.saving) await decisionSaved(entry);
  if (entry.receipt || ctx.approvalRecords.get(approvalId) !== entry) return;
  await ctx.commitApproval(approvalId, entry.target, decision);
}

/**
 * Ends one approval of a turn that is being stopped, whether or not the decision can be saved and
 * told. `unsaved` hears why it could not.
 */
export async function endApproval(
  ctx: RuntimeContext,
  approvalId: string,
  entry: ApprovalRecord,
  decision: "denied" | "cancelled",
  unsaved: (error: unknown) => void,
): Promise<void> {
  try {
    await closeApproval(ctx, approvalId, entry, decision);
  } catch (error) {
    unsaved(error);
    // What waits is answered even if telling the windows fails as well.
    entry.settle(entry.receipt?.decision ?? decision);
    if (entry.receipt) return;
    ctx.approvalRecords.delete(approvalId);
    announceDecision(ctx, entry, { scope: entry.scope, approvalId, decision });
  }
}

/**
 * Denies what waits in a profile one of whose permissions is being revoked, and stops its turns.
 * Resolves once every denial is saved and told, and never rejects. Call it inside `serializeQueue`:
 * no answer can then come between the denials.
 */
export async function denyRevoked(
  ctx: RuntimeContext,
  profileId: string,
  family: GrantRecord["family"],
): Promise<void> {
  const unsaved = (error: unknown) =>
    ctx.reportFailure("the denial of a revoked permission's approval was not saved", error);
  try {
    for (const pending of ctx.pendingPluginApprovals.values())
      if (pending.target.execution.profileId === profileId) pending.settle(false);
    // Sent to the journal before the turns are stopped: it takes no decision for a turn that ended.
    const denials = [...ctx.approvalRecords]
      .filter(([, entry]) => !entry.receipt && entry.execution.profileId === profileId)
      .map(([approvalId, entry]) => endApproval(ctx, approvalId, entry, "denied", unsaved));
    for (const active of ctx.activeTurns.values())
      if (active.execution.profileId === profileId) active.controller.abort();
    // No time limit ends a stdio server started under a command grant, so revoking one stops them.
    if (family === "command") for (const mcp of ctx.folderMcp.values()) mcp.stopStdio(profileId);
    for (const denial of await Promise.allSettled(denials))
      if (denial.status === "rejected") throw denial.reason;
  } catch (error) {
    ctx.reportFailure("not every window was told what a revoked permission denied", error);
  }
}

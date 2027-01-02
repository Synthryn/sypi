import type { RuntimeContext } from "./context.ts";
import { removeQueued } from "./queue-remove.ts";
import { closeApproval } from "./revoked-approvals.ts";

// A private session whose windows are gone. One may only have lost its connection, so the session is
// kept for it a while. After that its work ends: only its own windows are told that it waits for an
// answer, and while it does nobody else's message starts.

const RETURN_GRACE_MS = 10 * 60_000;

const graceOf = (ctx: RuntimeContext): number => ctx.options.privateReturnMs ?? RETURN_GRACE_MS;

/** Whether a window is in the session, or was and may still erase it. */
function isOpen(ctx: RuntimeContext, sessionId: string): boolean {
  for (const { session } of ctx.windows.values())
    if (session.identity.sessionId === sessionId) return true;
  for (const opened of ctx.openedSessions.values()) if (opened.has(sessionId)) return true;
  return false;
}

/** How long a window may still come back to the session; 0 when none is expected. */
function graceLeft(ctx: RuntimeContext, sessionId: string): number {
  const left = ctx.leftPrivate.get(sessionId);
  return left === undefined ? 0 : Math.max(0, left + graceOf(ctx) - Date.now());
}

/** Whether a window is in the private session or may come back to it. */
export const stillOwned = (ctx: RuntimeContext, sessionId: string): boolean =>
  isOpen(ctx, sessionId) || graceLeft(ctx, sessionId) > 0;

/** Starts the wait for a window to return to these private sessions, which one just left. */
export function leavePrivate(ctx: RuntimeContext, sessionIds: Iterable<string>): void {
  for (const sessionId of sessionIds) {
    if (ctx.privateWork.get(sessionId) !== sessionId) continue;
    ctx.leftPrivate.set(sessionId, Date.now());
    endAfter(ctx, sessionId, graceOf(ctx));
  }
}

function endAfter(ctx: RuntimeContext, sessionId: string, delay: number): void {
  setTimeout(() => {
    if (ctx.closing || isOpen(ctx, sessionId)) return;
    const more = graceLeft(ctx, sessionId);
    if (more > 0) endAfter(ctx, sessionId, more);
    else
      void endWork(ctx, sessionId).catch((error: unknown) =>
        ctx.reportFailure("the work of a private session that was left could not be ended", error),
      );
  }, delay).unref();
}

/** Whether the session's work has ended for good unless a window opens it again. */
export function leftForGood(ctx: RuntimeContext, sessionId: string): boolean {
  const owner = ctx.privateWork.get(sessionId);
  return owner !== undefined && ctx.leftPrivate.has(owner) && !stillOwned(ctx, owner);
}

const belongsTo = (ctx: RuntimeContext, sessionId: string) => (id: string) =>
  ctx.privateWork.get(id) === sessionId;

/** Denies what the session asks for, stops what runs in it and holds what waits in it. */
function endWork(ctx: RuntimeContext, sessionId: string): Promise<void> {
  const ours = belongsTo(ctx, sessionId);
  return ctx.serializeQueue(async () => {
    if (isOpen(ctx, sessionId)) return;
    for (const [approvalId, entry] of ctx.approvalRecords)
      if (entry.receipt === undefined && ours(entry.scope.identity.sessionId))
        await closeApproval(ctx, approvalId, entry, "denied");
    for (const pending of ctx.pendingPluginApprovals.values())
      if (ours(pending.target.approvalId)) pending.settle(false);
    const shell = ctx.userShellRun;
    if (shell !== undefined && ours(shell.sessionId)) shell.controller.abort();
    for (const turn of ctx.activeTurns.values())
      if (ours(turn.identity.sessionId)) await ctx.stopActiveTurn(turn);
    ctx.childWork.stopSession(sessionId);
    for (const entry of ctx.queue.values()) {
      const { identity } = entry.receipt.scope;
      if (!ours(identity.sessionId)) continue;
      delete entry.resumeAfterStop;
      ctx.pauseSession(identity, "stopped");
    }
    ctx.publishQueue();
  });
}

/** Takes the messages that wait in a private session nobody returns to out of the queue. */
export function dropWaiting(ctx: RuntimeContext, sessionId: string): Promise<void> {
  const ours = belongsTo(ctx, sessionId);
  return ctx.serializeQueue(async () => {
    for (const entry of Array.from(ctx.queue.values()))
      if (
        ours(entry.receipt.scope.identity.sessionId) &&
        (entry.receipt.state === "queued" || entry.receipt.state === "suspended")
      )
        await removeQueued(ctx, entry);
  });
}

import type { RuntimeContext } from "./context.ts";
import { removeQueued } from "./queue-remove.ts";
import { pauseKey } from "./session-state.ts";

/** Woken turns remembered at once; one forgotten belongs to no window. */
const WOKEN_KEPT = 1000;

/** Remembers that `submissionId`, a turn no person sent, works for the window `clientId`. */
export function wokenFor(ctx: RuntimeContext, submissionId: string, clientId: string): void {
  ctx.wokenFor.set(submissionId, clientId);
  if (ctx.wokenFor.size > WOKEN_KEPT)
    ctx.wokenFor.delete(ctx.wokenFor.keys().next().value as string);
}

/** The client that the turn at the root of `runId`'s agents works for, while its agents are kept. */
function clientOfAgents(ctx: RuntimeContext, runId: string): string | undefined {
  let root = runId;
  for (;;) {
    const parent = ctx.childSnapshots.get(root)?.parent.execution.runId;
    if (parent === undefined) return ctx.childFamilies.get(root)?.clientId;
    root = parent;
  }
}

/**
 * The client whose work a run is: the one that sent its message or, for a turn started by an agent
 * or a command, the one whose turn had started those. An agent works for its parent's client.
 */
export function clientOfRun(
  ctx: RuntimeContext,
  scope: { readonly clientId: string; readonly submissionId: string },
  runId?: string,
): string {
  const agents = runId === undefined ? undefined : clientOfAgents(ctx, runId);
  return agents ?? ctx.wokenFor.get(scope.submissionId) ?? scope.clientId;
}

/** The client whose work a new background command is, started by a turn or by an agent. */
export function clientOfJob(
  ctx: RuntimeContext,
  job: Parameters<NonNullable<RuntimeContext["runTools"]["jobs"]["clientOf"]>>[0],
): string {
  const [, , sessionId] = JSON.parse(job.sessionKey) as [string, string, string];
  const agent = [...ctx.childSnapshots.values()].findLast(
    ({ child }) => child.identity.sessionId === sessionId,
  );
  return clientOfRun(ctx, job.scope, agent?.child.execution.runId);
}

/** The client whose turn or agent `runId` is; undefined for a plugin that acts outside a run. */
export function clientOfPluginJob(ctx: RuntimeContext, runId: string | null): string | undefined {
  if (runId === null) return undefined;
  const turn = [...ctx.activeTurns.values()].find((active) => active.execution.runId === runId);
  const scope =
    turn &&
    [...ctx.queue.values()].find(({ receipt }) => receipt.scope.submissionId === turn.submissionId)
      ?.receipt.scope;
  return scope ? clientOfRun(ctx, scope, runId) : clientOfAgents(ctx, runId);
}

/** What `clientId` has going, in any session: its messages, its turn and the agents of its turns. */
function workOf(ctx: RuntimeContext, clientId: string) {
  const rows = [...ctx.queue.values()].filter(
    ({ receipt }) => clientOfRun(ctx, receipt.scope) === clientId,
  );
  return {
    queued: rows.filter(({ receipt }) => receipt.state === "queued"),
    running: rows.filter(({ receipt }) => receipt.state === "running"),
    agents: [...ctx.childSnapshots.values()].filter(
      ({ lifecycle, parent }) =>
        lifecycle !== "terminal" && clientOfAgents(ctx, parent.execution.runId) === clientId,
    ),
  };
}

/** What a window is asked about before it quits. */
export function workState(ctx: RuntimeContext, clientId: string) {
  const { queued, running, agents } = workOf(ctx, clientId);
  const waiting = running.some(({ receipt }) => {
    const turn = ctx.activeTurns.get(receipt.scope.submissionId);
    return turn !== undefined && ctx.pendingApprovalIds(turn).length > 0;
  });
  return {
    /** Messages waiting to be answered, or being answered. */
    turns: queued.length + running.length > 0,
    /** Agents and commands that go on without a turn, and the person's own `!` command. */
    background:
      agents.length > 0 ||
      ctx.runTools.jobs.runsFor(clientId) ||
      ctx.userShellRun?.clientId === clientId,
    approvalWaitMinutes: waiting ? approvalWaitMinutes(ctx) : null,
  };
}

/** Minutes a run waiting on an approval outlives its client (0: for ever). */
export const approvalWaitMinutes = (ctx: RuntimeContext): number =>
  Math.ceil(ctx.approvalWindowMs / 60_000);

/**
 * Stops what `clientId` has going and nothing else. False when one of its turns is just starting or
 * ending, so that there is nothing to stop yet; the rest is stopped all the same.
 */
export async function stopWorkOf(ctx: RuntimeContext, clientId: string): Promise<boolean> {
  const stopped = await ctx.serializeQueue(async () => {
    const { queued, running, agents } = workOf(ctx, clientId);
    // Before the stop, or the next one would start; one left behind keeps the runtime busy.
    for (const entry of queued) await removeQueued(ctx, entry);
    const turns = running.flatMap(
      ({ receipt }) => ctx.activeTurns.get(receipt.scope.submissionId) ?? [],
    );
    for (const turn of turns) {
      // A stop holds what waits behind it in the session; what someone else sent there goes on.
      const others = [...ctx.queue.values()].some(
        (entry) =>
          entry.receipt.state === "queued" &&
          pauseKey(entry.receipt.scope.identity) === pauseKey(turn.identity) &&
          !ctx.heldByPause(entry),
      );
      if (others) ctx.continueAfterStop.add(JSON.stringify(turn.identity) + turn.submissionId);
      await ctx.stopActiveTurn(turn, "turn");
    }
    for (const { parent } of agents) ctx.childWork.stop(parent.execution.runId);
    return turns.length === running.length;
  });
  if (ctx.userShellRun?.clientId === clientId) ctx.userShellRun.controller.abort();
  await ctx.runTools.jobs.stopFor(clientId);
  return stopped;
}

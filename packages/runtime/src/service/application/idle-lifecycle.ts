import { resumeWaitingForSpace, stopWaitingForSpace } from "../../storage/full-disk.ts";
import { revokeContinuationAllowance } from "../../plugins/continuation-allowance.ts";
import { todoSessionKey } from "../../tools/todo.ts";
import type { PrivateLocalPrincipal } from "../local-service.ts";
import type { ActiveTurn } from "./runtime-state.ts";
import { sameExecution } from "../../sessions/command-result.ts";
import { pauseKey } from "./session-state.ts";
import type { RuntimeContext } from "./context.ts";
import { endApproval } from "./revoked-approvals.ts";
import { leavePrivate } from "./left-private.ts";

/**
 * Stops the turn of a subagent when `signal` aborts. What it returns ends that and waits for a stop
 * under way; it never rejects, as the turn has to clean up after a stop that failed too.
 */
export function stopOnAbort(
  ctx: RuntimeContext,
  turn: ActiveTurn,
  signal: AbortSignal | undefined,
): () => Promise<void> {
  let stopped: Promise<unknown> | undefined;
  const stop = () => {
    stopped = ctx
      .stopActiveTurn(turn)
      .catch((error: unknown) =>
        ctx.reportFailure("a subagent's turn did not stop cleanly", error),
      );
  };
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  return async () => {
    signal?.removeEventListener("abort", stop);
    await stopped;
  };
}

export function installIdleLifecycle(ctx: RuntimeContext): void {
  ctx.updateIdle = updateIdle;

  const modelCatalogueControllers = new Set<AbortController>();
  ctx.modelCatalogueControllers = modelCatalogueControllers;
  ctx.closing = false;
  const controllingUsers = new Set<string>();
  ctx.controllingUsers = controllingUsers;
  const attachedClients = new Set<string>();
  ctx.isAttached = (connectionId) => attachedClients.has(connectionId);
  let idleTimer: NodeJS.Timeout | undefined;

  ctx.approvalWindowMs = ctx.options.approvalUnattendedMs ?? 3_600_000;
  /** When the runtime lost its last client; undefined while one is attached. */
  let unattendedSince: number | undefined;
  /** When each pending approval first appeared, so an approval raised unattended gets its own window. */
  const approvalSince = new Map<string, number>();
  /** Set by a user's retire request: the runtime exits as soon as nothing is attached or running. */
  ctx.retiring = false;
  const pendingApprovalIds = (turn: ActiveTurn): string[] => [
    ...[...ctx.approvalRecords]
      .filter(
        ([, record]) =>
          record.receipt === undefined && sameExecution(record.execution, turn.execution),
      )
      .map(([id]) => id),
    ...[...ctx.pendingPluginApprovals]
      .filter(([, pending]) => pending.target.execution.runId === turn.execution.runId)
      .map(([id]) => id),
  ];
  ctx.pendingApprovalIds = pendingApprovalIds;
  /**
   * A run that waits only for an approval is live work for the unattended window, then it
   * stops counting. Infinity: the window is 0 and the approval waits for ever.
   */
  const approvalDeadline = (ids: readonly string[]): number =>
    ctx.approvalWindowMs === 0
      ? Infinity
      : Math.max(...ids.map((id) => Math.max(approvalSince.get(id) ?? 0, unattendedSince ?? 0))) +
        ctx.approvalWindowMs;
  /** Milliseconds until the runtime counts as idle, or undefined while live work holds it. */
  function idleEligible(): number | undefined {
    if (
      ctx.closing ||
      !ctx.idleWait ||
      // Only windows keep the runtime: a model or plugin connection is not someone attending it.
      controllingUsers.size > 0 ||
      ctx.mcpConnectionRequests.size > 0 ||
      // Turn dispatches are judged by their turns below; every other dispatch is live work.
      ctx.activeDispatches.size > ctx.turnDispatches.size ||
      ctx.turnDispatches.size > ctx.activeTurns.size
    )
      return undefined;
    const now = Date.now();
    let wait = 0;
    for (const turn of ctx.activeTurns.values()) {
      const ids = pendingApprovalIds(turn);
      if (ids.length === 0) return undefined;
      if (!ctx.retiring) wait = Math.max(wait, approvalDeadline(ids) - now);
    }
    if (wait === Infinity) return undefined;
    for (const entry of ctx.queue.values())
      if (
        entry.receipt.state === "queued" &&
        !ctx.queuePauses.has(pauseKey(entry.receipt.scope.identity))
      )
        return undefined;
    return wait;
  }
  function updateIdle() {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    const now = Date.now();
    if (attachedClients.size > 0) unattendedSince = undefined;
    else unattendedSince ??= now;
    const live = new Set([...ctx.approvalRecords.keys(), ...ctx.pendingPluginApprovals.keys()]);
    for (const id of approvalSince.keys()) if (!live.has(id)) approvalSince.delete(id);
    for (const id of live) if (!approvalSince.has(id)) approvalSince.set(id, now);
    const wait = idleEligible();
    if (wait === undefined) return;
    idleTimer = setTimeout(
      () => {
        idleTimer = undefined;
        // An approval may have been answered after the timer was armed.
        const left = idleEligible();
        if (left === undefined) return;
        if (left > 0) return updateIdle();
        ctx.idleWait?.resolve();
        ctx.idleWait = undefined;
      },
      ctx.retiring ? 0 : wait + (ctx.idleWait?.timeoutMs ?? 0),
    );
  }
  let detachTimer: ReturnType<typeof setTimeout> | undefined;
  let detachGeneration = 0;
  const clearDetachTimer = () => {
    detachGeneration++;
    if (detachTimer !== undefined) clearTimeout(detachTimer);
    detachTimer = undefined;
  };
  ctx.clearDetachTimer = clearDetachTimer;
  const stopActiveTurn: RuntimeContext["stopActiveTurn"] = async (active, reach = "session") => {
    ctx.pauseSession(active.identity, "stopped");
    revokeContinuationAllowance(active.identity);
    // A pending "keep working" prompt of this session answers Deny.
    for (const [consent, identity] of ctx.consentPrompts)
      if (pauseKey(identity) === pauseKey(active.identity)) consent.abort();
    // Another Stop also pauses messages admitted after the previous Stop.
    for (const entry of ctx.queue.values())
      if (pauseKey(entry.receipt.scope.identity) === pauseKey(active.identity))
        delete entry.resumeAfterStop;
    ctx.publishQueue();
    const startedStopping = !active.controller.signal.aborted;
    if (startedStopping) active.controller.abort();
    // The file tools get no run signal, so their secret-file card is closed here.
    ctx.runTools.asks.withdraw(active.identity, "env-files");
    // A stopped session leaves no command running behind it, unless the jobs setting keeps them.
    if (reach === "session") await ctx.runTools.jobs.stopForRun(todoSessionKey(active.identity));
    ctx.childWork.stop(active.execution.runId);
    if (reach === "session") ctx.childWork.stopSession(active.identity.sessionId);
    const failures: unknown[] = [];
    const failed = (error: unknown) => void failures.push(error);
    for (const [approvalId, entry] of ctx.approvalRecords) {
      if (!entry.receipt && sameExecution(entry.execution, active.execution))
        await endApproval(ctx, approvalId, entry, "cancelled", failed).catch(failed);
    }
    if (failures.length > 0) throw failures[0];
    return startedStopping;
  };
  ctx.stopActiveTurn = stopActiveTurn;
  const stopAllWork = async () => {
    stopWaitingForSpace(ctx.journal);
    for (const pending of ctx.pendingPluginApprovals.values()) pending.settle(false);
    for (const consent of ctx.consentPrompts.keys()) consent.abort();
    await ctx.serializeQueue(async () => {
      ctx.pauseAllSessions();
      for (const active of ctx.activeTurns.values()) await stopActiveTurn(active);
      ctx.publishQueue();
    });
    while (ctx.activeDispatches.size > 0) await Promise.all(ctx.activeDispatches);
    // Another window can keep this runtime alive.
    if (!ctx.closing) resumeWaitingForSpace(ctx.journal);
  };
  ctx.stopAllWork = stopAllWork;
  const stopDetachedWork = () => {
    ctx.pauseAllSessions();
    void ctx
      .serializeQueue(async () => {
        for (const active of ctx.activeTurns.values()) await stopActiveTurn(active);
      })
      .catch(ctx.pauseAllSessions);
  };
  const connectionAuthenticated = (
    connectionId: string,
    principal: PrivateLocalPrincipal,
    clientInstanceId: string,
    namesSession: boolean,
  ) => {
    attachedClients.add(connectionId);
    if (!namesSession) ctx.olderClients.add(connectionId);
    if (!ctx.closing && principal === "user") {
      controllingUsers.add(connectionId);
      ctx.clientInstances.set(connectionId, clientInstanceId);
      ctx.clientActivity.set(connectionId, { sessionId: undefined, lastActiveMs: Date.now() });
      clearDetachTimer();
      ctx.promoteQueue();
    }
    updateIdle();
  };
  ctx.connectionAuthenticated = connectionAuthenticated;
  const connectionClosed = (connectionId: string, principal: PrivateLocalPrincipal | undefined) => {
    ctx.cancelMcpConnectionRequests(connectionId);
    ctx.hostTools.connectionClosed(connectionId);
    void ctx.acpMcp.closeConnection(connectionId).catch((error: unknown) => {
      process.emitWarning(
        `ACP MCP servers of connection ${connectionId} did not close: ${String(error)}`,
      );
    });
    attachedClients.delete(connectionId);
    ctx.olderClients.delete(connectionId);
    const controlled = controllingUsers.delete(connectionId);
    updateIdle();
    for (const sessionId of ctx.pluginAttachments.get(connectionId) ?? [])
      ctx.sessionPluginEvent(sessionId, "session.detached");
    ctx.pluginAttachments.delete(connectionId);
    ctx.portable?.disconnect(connectionId);
    ctx.options.pluginManagement?.disconnect(connectionId);
    ctx.savedSubscribers.delete(connectionId);
    ctx.savedNoticeChannels.delete(connectionId);
    ctx.queueFollowers.delete(connectionId);
    ctx.clientInstances.delete(connectionId);
    ctx.clientActivity.delete(connectionId);
    ctx.runTools.addresses.privateConnections.delete(connectionId);
    const left = new Set(ctx.openedSessions.get(connectionId));
    const shown = ctx.windows.get(connectionId)?.session.identity.sessionId;
    if (shown !== undefined) left.add(shown);
    ctx.openedSessions.delete(connectionId);
    // The closed window's session stays wherever a run, queue entry or other window keeps it.
    if (ctx.windows.delete(connectionId)) void ctx.reconcileSessionHosts();
    leavePrivate(ctx, left);
    if (
      ctx.closing ||
      principal !== "user" ||
      !controlled ||
      ctx.detachSettings.behavior !== "stop" ||
      controllingUsers.size !== 0
    ) {
      return;
    }
    const generation = ++detachGeneration;
    detachTimer = setTimeout(() => {
      if (generation !== detachGeneration || ctx.closing || controllingUsers.size !== 0) {
        return;
      }
      detachTimer = undefined;
      stopDetachedWork();
    }, ctx.detachSettings.graceMs);
    detachTimer.unref();
  };
  ctx.connectionClosed = connectionClosed;
}

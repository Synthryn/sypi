import { stopWaitingForSpace } from "../storage/full-disk.ts";
import { randomUUID } from "node:crypto";
import { startPrivateLocalService, type PrivateLocalService } from "./local-service.ts";
import type { PrivateRuntimeApplicationOptions } from "./application/types.ts";
import type { WakeSession } from "../wake/views.ts";
import type { RuntimeContext } from "./application/context.ts";
import {
  captureOptions,
  installBootstrap,
  privateStatePrecondition,
} from "./application/bootstrap.ts";
import { installTranscriptWindow } from "./application/transcript-window.ts";
import { installSharedState } from "./application/shared-state.ts";
import { installPluginHosting } from "./application/plugin-hosting.ts";
import { installAddresses } from "./application/addresses.ts";
import { installPluginSessions } from "./application/plugin-sessions.ts";
import { installQueue } from "./application/queue.ts";
import { installConsent } from "./application/consent.ts";
import { installMcpConnections } from "./application/mcp-connections.ts";
import { installUserShell } from "./application/user-shell.ts";
import { installIdleLifecycle } from "./application/idle-lifecycle.ts";
import { installRuntimeOwner } from "./application/runtime-owner.ts";
import { installQueuedExecution } from "./application/queued-execution.ts";
import { installDispatchCore } from "./application/dispatch/router.ts";
import { installRetainedOriginals } from "./application/retained-originals.ts";
import { closeAllKeepalives } from "../providers/anthropic/cache-keepalive.ts";
import { closeAllWarmers } from "../providers/anthropic/cache-warmer.ts";
import { installQueuedPlugins } from "./application/queued-plugins.ts";
import { installRequestDispatch } from "./application/request-dispatch.ts";

export interface PrivateRuntimeApplication {
  readonly socketPath: string;
  readonly credentialPaths: PrivateLocalService["credentialPaths"];
  /** Cancels every running turn, parks its approvals durably (no replay) and waits for the dispatches. */
  stopActiveWork(): Promise<void>;
  waitForActiveDispatches(): Promise<void>;
  waitForIdle(): Promise<void>;
  /**
   * The runtime's own connection to its current session and plugin registry, for work that must
   * run with no client attached (plugin wakes). Reading the plugin registry through it is refused
   * until the runtime has loaded its packages.
   * It is not an attached client: it neither holds the runtime up nor counts as a controlling user.
   */
  openWakeSession(): WakeSession;
  close(): Promise<void>;
}

export async function startPrivateRuntimeApplication(
  options: PrivateRuntimeApplicationOptions,
): Promise<PrivateRuntimeApplication> {
  const ctx = { options } as RuntimeContext;
  const provider = captureOptions(ctx);
  privateStatePrecondition(options.stateDirectory);

  // Everything that reads or writes the store runs only once this process owns it: opening the
  // journal repairs interrupted turns, which would cancel another runtime's running ones.
  const prepare = async () => {
    await installBootstrap(ctx, provider);
    await installTranscriptWindow(ctx);
    installSharedState(ctx);
    installPluginHosting(ctx);
    installAddresses(ctx);
    installPluginSessions(ctx);
    installQueue(ctx);
    await installConsent(ctx);
    installMcpConnections(ctx);
    installUserShell(ctx);
    installIdleLifecycle(ctx);
    await installRuntimeOwner(ctx);
    installQueuedExecution(ctx);
    installDispatchCore(ctx);
    installRetainedOriginals(ctx);
    installQueuedPlugins(ctx);
    installRequestDispatch(ctx);
    await ctx.serializeQueue(async () => {
      await ctx.restoreQueue();
      const restored = [...ctx.queue.values()].map((entry) => entry.receipt);
      for (const receipt of new Set([...restored, ...ctx.recentTerminal.values()]))
        for (const approval of await ctx.journal.readApprovals(receipt.scope))
          ctx.committedApprovals.set(approval.approvalId, approval);
      await ctx.originalCollector.collect();
    });
  };

  try {
    ctx.service = await startPrivateLocalService({
      stateDirectory: options.stateDirectory,
      workspaceDirectory: options.workspaceDirectory,
      onOwnershipAcquired: prepare,
      dispatch: (...request) => ctx.dispatch(...request),
      onConnectionAuthenticated: (...connection) => ctx.connectionAuthenticated(...connection),
      onUserNoticeChannel: (connectionId, sendNotice) => {
        ctx.savedNoticeChannels.set(connectionId, sendNotice);
      },
      onConnectionClosed: (connectionId, principal) => {
        ctx.accounts.auth.cancelOwner(connectionId);
        ctx.connectionClosed(connectionId, principal);
      },
      onConnectionSettled: (connectionId) => {
        ctx.savedSubscribers.delete(connectionId);
        ctx.savedNoticeChannels.delete(connectionId);
        ctx.profileCatalog.releaseClientDrafts(connectionId);
      },
    });
  } catch (error) {
    ctx.releaseChildOwner?.();
    await ctx.originalCollector?.close().catch(() => undefined);
    await ctx.journal?.close().catch(() => undefined);
    throw error;
  }
  let retentionPending: Promise<unknown> = Promise.resolve();
  const retentionTimer = setInterval(() => {
    retentionPending = ctx
      .serializeQueue(() => ctx.originalCollector.collect())
      .catch((error: unknown) => {
        process.emitWarning(`Original retention failed: ${String(error)}`);
      });
  }, 60_000);
  retentionTimer.unref();
  let tornDown = false;

  return {
    socketPath: ctx.service.socketPath,
    credentialPaths: ctx.service.credentialPaths,
    waitForIdle(): Promise<void> {
      if (ctx.idleWait) throw new Error("idle shutdown is already being watched");
      return new Promise<void>((resolveIdle) => {
        ctx.idleWait = { timeoutMs: ctx.idleTimeoutMs, resolve: resolveIdle };
        ctx.updateIdle();
      });
    },
    openWakeSession() {
      const connectionId = `runtime-wake-${randomUUID()}`;
      const listeners = new Set<(frame: Uint8Array) => void>();
      const send = (frame: Uint8Array): boolean => {
        for (const listener of listeners) listener(frame);
        return true;
      };
      ctx.savedNoticeChannels.set(connectionId, send);
      ctx.savedSubscribers.add(connectionId);
      return {
        identity: () => ctx.windowOf(connectionId).session.identity,
        profileId: () => ctx.windowOf(connectionId).session.profile.id,
        onReady(listener) {
          ctx.pluginReadyListeners.add(listener);
          return () => void ctx.pluginReadyListeners.delete(listener);
        },
        connection: {
          async sendFrame(frame) {
            const reply = await ctx.dispatch(frame, "user", send, connectionId);
            if (reply === undefined) throw new Error("the runtime gave no reply");
            return reply;
          },
          onFrame(listener) {
            listeners.add(listener);
            return () => void listeners.delete(listener);
          },
          async close() {
            listeners.clear();
            ctx.connectionClosed(connectionId, "user");
          },
        },
      };
    },
    stopActiveWork: ctx.stopAllWork,
    async waitForActiveDispatches(): Promise<void> {
      ctx.closing = true;
      stopWaitingForSpace(ctx.journal);
      ctx.cancelMcpConnectionRequests();
      ctx.updateIdle();
      for (const controller of ctx.modelCatalogueControllers) controller.abort();
      clearInterval(retentionTimer);
      await retentionPending;
      await ctx.originalCollector.close();
      ctx.clearDetachTimer();
      while (ctx.activeDispatches.size > 0) await Promise.all(ctx.activeDispatches);
      await ctx.service?.waitForActiveDispatches();
    },
    async close(): Promise<void> {
      if (!ctx.service) return;
      const service = ctx.service;
      const releaseService = async () => {
        await service.close();
        ctx.service = undefined;
      };
      // A request that was still running kept the socket and the lease; all else has ended.
      if (tornDown) return releaseService();
      ctx.closing = true;
      stopWaitingForSpace(ctx.journal);
      // Every step runs even when one before it fails: a skipped journal close leaves its worker
      // holding the process open with no socket, so the runtime would never exit.
      const errors: unknown[] = [];
      const step = async (action: () => unknown): Promise<void> => {
        try {
          await action();
        } catch (error) {
          errors.push(error);
        }
      };
      await step(() => ctx.cancelMcpConnectionRequests());
      await step(() => ctx.updateIdle());
      await step(() => ctx.runTools.jobs.cancelAll());
      for (const consent of ctx.consentPrompts.keys()) await step(() => consent.abort());
      // Before the journal closes, so stopped children record their end instead of failing to.
      await step(() => ctx.childWork.stopAll());
      await step(() => ctx.accounts.auth.close());
      await step(() => ctx.usage.close());
      await step(() => ctx.accounts.closeAgents());
      await step(() => ctx.mcpOAuth.close());
      await step(() => ctx.acpMcp.closeAll());
      for (const connections of ctx.folderMcp.values()) await step(() => connections.close());
      clearInterval(retentionTimer);
      await step(() => retentionPending);
      await step(() => ctx.originalCollector.close());
      for (const controller of ctx.modelCatalogueControllers) controller.abort();
      await step(() => ctx.clearDetachTimer());
      await step(() => service.waitForActiveDispatches("client.provider.models.list"));
      await step(releaseService);
      await step(() => closeAllWarmers());
      await step(() => closeAllKeepalives());
      await step(() => ctx.accounts.sockets.close());
      for (const sessionId of ctx.pluginSessions.keys())
        await step(() => ctx.sessionPluginEvent(sessionId, "session.closed"));
      ctx.pluginSessions.clear();
      for (const entry of ctx.queue.values()) {
        await step(() => entry.lease?.release());
        await step(() => entry.releaseCustomization?.());
      }
      await step(() => ctx.releaseChildOwner?.());
      for (const pending of ctx.pendingPluginApprovals.values())
        await step(() => pending.settle(false));
      await step(() => ctx.settleSessionHosts());
      await step(() => ctx.managedPlugins?.close());
      await step(() => ctx.journal.close());
      tornDown = true;
      if (errors.length > 0)
        throw new AggregateError(errors, "could not cleanly close the runtime");
    },
  };
}

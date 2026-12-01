import { type PluginPresentationBackend } from "../plugins/dispatch-presentation.ts";
import { type PluginConsentTarget } from "../plugins/dispatch-effects.ts";
import type { SubscriptionUsage } from "../../../protocol/src/subscription-usage.ts";
import type { ChildWorkStatus } from "../../../protocol/src/child-work-contract.ts";
import type { ModelContextLimits } from "../context/capacity.ts";
import type { GrantEnforcement } from "./grants.ts";
import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { ApprovalPreview } from "./approval-preview.ts";
import { randomUUID } from "node:crypto";
import type { EventHistoryIdentity, TodoPhase } from "../../../protocol/src/event-contract.ts";
import type { PrivateNextDestination } from "../../../protocol/src/provider-destination.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type { PrivateSavedSidebarRead } from "../profiles/drafts/types.ts";
import type { ResolvedProfile } from "../profiles/resolve.ts";
import { startPrivateLocalService, type PrivateLocalService } from "./local-service.ts";
import type {
  JournalQueueReceipt,
  JournalScope,
  JournalApprovalReceipt,
} from "../storage/journal.ts";
import type {
  RuntimeCommandApprovalPrompt,
  RuntimeCommandPolicy,
  RuntimeCommandSettingsSummary,
} from "../sessions/command-execution.ts";
import type { FileToolDescriptions } from "../context/tool-descriptions.ts";
import type { createRuntimeClientPeer } from "../sessions/client-turn-peer.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileUserPolicy,
} from "../tools/managed-files/types.ts";
import type { GenerateContentSelection } from "../providers/_dialects/generate-content.ts";
import type { MessagesSelection } from "../providers/_dialects/messages.ts";
import type { BedrockConverseSelection } from "../providers/amazon-bedrock/converse.ts";
import type { ResponsesSelection } from "../providers/_dialects/responses.ts";
import type {
  ChatCompletionsOptions,
  ChatCompletionsSelection,
} from "../providers/_dialects/chat-completions-request.ts";
import type { PluginCommandDispatcher } from "../plugins/dispatch.ts";
import type { PluginEventPublisher } from "../plugins/hooks.ts";
import type { EffectCapability, EffectBackendContext } from "../plugins/effects.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PublicIdentity } from "../../../protocol/src/public-session-methods.ts";
import type { WakeSession } from "../wake/views.ts";
import type { PrivatePluginManagement } from "./plugin-management.ts";
import type {
  SessionContext,
  PrivateRuntimeApprovalOperation,
  PrivateRuntimeApprovalPrincipal,
} from "./application/runtime-state.ts";
import type { RuntimeContext } from "./application/context.ts";
import { installBootstrap } from "./application/bootstrap.ts";
import { installTranscriptWindow } from "./application/transcript-window.ts";
import { installSharedState } from "./application/shared-state.ts";
import { installPluginHosting } from "./application/plugin-hosting.ts";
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
import { installQueuedPlugins } from "./application/queued-plugins.ts";
import { installRequestDispatch } from "./application/request-dispatch.ts";

interface PrivateRuntimeProviderBase {
  readonly label: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly fetcher: typeof fetch;
  readonly toolDescriptions?: FileToolDescriptions;
  readonly contextLimits?: ModelContextLimits;
  readonly subscriptionUsage?: () => SubscriptionUsage | undefined;
}

export type PrivateRuntimeProvider =
  | (PrivateRuntimeProviderBase & {
      readonly kind?: "responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "xai-responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "meta-responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "azure-responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "messages";
      readonly selection: MessagesSelection;
      readonly maxOutputTokens: number;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "generate-content";
      readonly selection: GenerateContentSelection;
      readonly maxOutputTokens: number;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "bedrock-converse";
      readonly selection: BedrockConverseSelection;
      readonly maxOutputTokens: number;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "chat-completions";
      readonly selection: ChatCompletionsSelection;
    } & ChatCompletionsOptions);

export interface PrivateRuntimeProviderBindingSummary {
  readonly label: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly contextLimits?: ModelContextLimits;
  readonly family?: string;
  readonly model?: string;
  readonly subscriptionUsage?: SubscriptionUsage;
}

export interface PrivateRuntimeApplicationOptions {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  /** Interval between elapsed heartbeats of a running tool, in milliseconds; 0 disables them. */
  readonly toolHeartbeatMs?: number;
  /** Unattended reclamation delay in milliseconds; defaults to 30 seconds. */
  readonly idleTimeoutMs?: number;
  /**
   * How long a run waiting on an approval nobody can see still counts as live work once no
   * client is attached (default 60 minutes; 0 waits for ever). The user's policy replaces it.
   */
  readonly approvalUnattendedMs?: number;
  /** Lets channel packages open `ws:` links to this machine; development builds and tests only, never production. */
  readonly channelLoopbackDevelopment?: boolean;
  readonly skillsSettingsRootDirectory?: string;
  readonly mcpSettingsRootDirectory?: string;
  readonly originalRetentionClock?: () => number;
  readonly lastUserDetach?: "continue" | "stop";
  readonly lastUserDetachGraceMs?: number;
  readonly provider?: PrivateRuntimeProvider;
  readonly additionalProviders?: readonly PrivateRuntimeProvider[];
  readonly grants?: ManagedFileUserPolicy["grants"];
  /** Trusted, process-local Skill selection supplied by the headless CLI only. */
  readonly selectedSkillIds?: readonly string[];
  readonly commandPolicy?: RuntimeCommandPolicy;
  readonly selectMcpTools?: (
    context: Parameters<
      NonNullable<Parameters<typeof createRuntimeClientPeer>[0]["selectMcpTools"]>
    >[0],
  ) => readonly SelectedMcpTool[];
  readonly pluginManagement?: PrivatePluginManagement;
  readonly pluginRoute?: {
    readonly dispatcher: PluginCommandDispatcher;
    readonly events: PluginEventPublisher;
    bindConsent?(
      grants: GrantEnforcement,
      request: (target: PluginConsentTarget, context: EffectBackendContext) => Promise<boolean>,
    ): void;
    readonly contributions?: {
      readonly presentation: PluginPresentationBackend;
      readonly mode: ContributionMode;
    };
    authenticateAttachment(
      connectionId: string,
      attachmentId: string,
      identity: EventHistoryIdentity,
    ): boolean;
    permissions(profile: ResolvedProfile): readonly EffectCapability[];
    holds?(
      profileId: string,
      pkg: { readonly origin: string; readonly id: string },
      capability: EffectCapability,
    ): boolean;
  };
}

export interface PrivateRuntimeProfileSummary {
  readonly id: string;
  readonly label: string;
  readonly revision: string;
}

export interface PrivateRuntimeSnapshot {
  readonly onboarding?: "first-run" | "profile-deleted";
  readonly savedSidebar: PrivateSavedSidebarRead;
  readonly selectionRevision?: string;
  readonly queue?: {
    readonly epoch: string;
    readonly cursor: string;
    readonly providerCapacity: 1;
    /** Sessions whose queued messages are held; every other session's queue keeps running. */
    readonly pausedSessions: readonly EventHistoryIdentity[];
    readonly mode: "fifo" | "single-controller";
    readonly controller: string | null;
    readonly approvals: readonly JournalApprovalReceipt[];
    readonly waitingApprovals: readonly {
      readonly approvalId: string;
      readonly target: ControlValue;
    }[];
    readonly children?: readonly ChildWorkStatus[];
    readonly rows: readonly {
      readonly scope: JournalScope;
      readonly admissionSequence: string;
      readonly state: JournalQueueReceipt["state"];
      readonly version: string;
      readonly profileId: string;
      readonly text: string;
    }[];
  };
  readonly frame: string;
  /** The conversation's current todo list, so a client attaching mid-run starts from it. */
  readonly todos?: readonly TodoPhase[];
  /** Questions the model asked that nobody has answered, so a client attaching mid-run shows them. */
  readonly asks?: readonly ControlValue[];
  readonly profile: { readonly id: string; readonly label: string };
  readonly profiles: readonly PrivateRuntimeProfileSummary[];
  readonly transcript: readonly {
    readonly id: string;
    readonly kind: "assistant" | "user" | "tool" | "system";
    /** `running` only for a user shell command still producing output. */
    readonly status: "completed" | "failed" | "cancelled" | "unknown" | "running";
    readonly title: string;
    readonly content: string;
    readonly original?: { readonly submissionId: string; readonly effectId: string };
    readonly canonicalMessage?: true;
    /** The tool's name, when the runtime could read the call back. */
    readonly tool?: string;
    /** The call's arguments as a JSON object string. */
    readonly input?: string;
    /** A command's exit code. */
    readonly exitCode?: number;
    readonly durationMs?: number;
    /** A compaction marker's count of records its summary replaced. */
    readonly replaced?: number;
  }[];
  readonly providerLabel: string;
  readonly nextDestination: PrivateNextDestination;
  readonly pendingApproval?: PrivateRuntimeApproval;
  readonly activeStop?: {
    readonly identity: EventHistoryIdentity;
    readonly submissionId: string;
    readonly execution: SessionContext["execution"];
    readonly status: "active" | "stopping";
  };
}

export interface PrivateRuntimeCommandState {
  readonly settings: RuntimeCommandSettingsSummary;
  readonly pendingApproval?: PrivateRuntimeCommandApproval;
  readonly activeStop?: PrivateRuntimeSnapshot["activeStop"];
}

export interface PrivateRuntimeCommandApproval extends RuntimeCommandApprovalPrompt {
  readonly approvalId: string;
}

export interface PrivateRuntimeCommandApprovalTarget {
  readonly approvalId: string;
  readonly callId: string;
  readonly execution: PrivateRuntimeCommandApproval["execution"];
  readonly binding: string;
}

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

export interface PrivateRuntimeApproval {
  readonly approvalId: string;
  readonly approvalBinding: string;
  readonly operation?: PrivateRuntimeApprovalOperation;
  readonly principal?: PrivateRuntimeApprovalPrincipal;
  readonly execution: ManagedFileApprovalRequest["execution"];
  readonly grantId: string;
  readonly path: string;
  readonly resourcePath: string;
  readonly expectedRevision: string;
  readonly replacementDigest: string;
  readonly replacement: string;
  /** The change the write would make, masked and bounded; absent for a read or when it cannot be shown. */
  readonly preview?: ApprovalPreview;
}
export async function startPrivateRuntimeApplication(
  options: PrivateRuntimeApplicationOptions,
): Promise<PrivateRuntimeApplication> {
  const ctx = { options } as RuntimeContext;
  await installBootstrap(ctx);
  await installTranscriptWindow(ctx);
  installSharedState(ctx);
  installPluginHosting(ctx);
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

  try {
    ctx.service = await startPrivateLocalService({
      stateDirectory: ctx.stateDirectory,
      workspaceDirectory: ctx.workspaceDirectory,
      onOwnershipAcquired: () =>
        ctx.serializeQueue(async () => {
          await ctx.restoreQueue();
          for (const { receipt } of ctx.queue.values())
            for (const approval of await ctx.journal.readApprovals(receipt.scope))
              ctx.committedApprovals.set(approval.approvalId, approval);
          await ctx.originalCollector.collect();
        }),
      dispatch: ctx.dispatch,
      onConnectionAuthenticated: ctx.connectionAuthenticated,
      onUserNoticeChannel: (connectionId, sendNotice) => {
        ctx.savedNoticeChannels.set(connectionId, sendNotice);
      },
      onConnectionClosed: (connectionId, principal) => {
        ctx.accounts.auth.cancelOwner(connectionId);
        ctx.connectionClosed(connectionId, principal);
      },
      onConnectionSettled: (connectionId) => {
        // Login transactions belong to this authenticated UI connection only.
        ctx.savedSubscribers.delete(connectionId);
        ctx.savedNoticeChannels.delete(connectionId);
        ctx.profileCatalog.releaseClientDrafts(connectionId);
      },
    });
  } catch (error) {
    ctx.releaseChildOwner?.();
    await ctx.originalCollector.close().catch(() => undefined);
    await ctx.journal.close().catch(() => undefined);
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
        identity: () => ctx.session.identity as unknown as PublicIdentity,
        profileId: () => ctx.session.profile.id,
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
      ctx.closing = true;
      ctx.cancelMcpConnectionRequests();
      ctx.updateIdle();
      await ctx.runTools.jobs.cancelAll();
      for (const consent of ctx.consentPrompts.keys()) consent.abort();
      ctx.accounts.auth.close();
      ctx.mcpOAuth.close();
      await ctx.mcpConnections.close();
      clearInterval(retentionTimer);
      await retentionPending;
      await ctx.originalCollector.close();
      for (const controller of ctx.modelCatalogueControllers) controller.abort();
      ctx.clearDetachTimer();
      await ctx.service.waitForActiveDispatches("client.provider.models.list");
      await ctx.service.close();
      for (const sessionId of ctx.pluginSessions.keys())
        ctx.sessionPluginEvent(sessionId, "session.closed");
      ctx.pluginSessions.clear();
      ctx.service = undefined;
      for (const entry of ctx.queue.values()) {
        entry.lease?.release();
        entry.releaseCustomization?.();
      }
      ctx.releaseChildOwner?.();
      for (const pending of ctx.pendingPluginApprovals.values()) pending.settle(false);
      await ctx.managedPlugins?.close();
      await ctx.journal.close();
    },
  };
}

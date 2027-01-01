import type { ChildWorkSnapshot } from "../../../../protocol/src/child-work-contract.ts";
import { parseSessionState } from "../../sessions/session-state.ts";
import { isPluginSlotSelections } from "../../../../protocol/src/plugin-customization-contract.ts";
import { createOriginalCollector } from "../../artifacts/originals.ts";
import { originalRetentionSettings } from "../../artifacts/retention.ts";
import { createChildUsage } from "../../usage/child-usage.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import type { JournalQueueReceipt } from "../../storage/journal.ts";
import type { CommittedPluginEvent } from "../../plugins/hooks.ts";
import type { GenerationLease } from "../../plugins/generations.ts";
import type { PluginObserverInput } from "../../../../protocol/src/plugin-hooks-contract.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import { AttachmentContributions, retainContribution } from "../plugin-contributions.ts";
import type { ActiveTurn, SessionContext, McpContextOperationOwner } from "./runtime-state.ts";
import { sessionIdentity, pauseKey } from "./session-state.ts";
import type { Admitted } from "./queued-execution.ts";
import { digest } from "./rpc-frames.ts";
import type { RuntimeContext } from "./context.ts";
import { leavePrivate } from "./left-private.ts";
import { joinPrivate, markPrivate } from "./private-work.ts";

export function installSharedState(ctx: RuntimeContext): void {
  ctx.indexQueue = indexQueue;
  ctx.restoreQueue = restoreQueue;
  ctx.admitPluginConfig = admitPluginConfig;
  ctx.pluginConfigRevision = pluginConfigRevision;
  ctx.pluginLayout = pluginLayout;

  const activeDispatches = new Set<Promise<void>>();
  ctx.activeDispatches = activeDispatches;
  /** The queue-head runs inside `activeDispatches`: one per admitted turn. */
  const turnDispatches = new Set<Promise<void>>();
  ctx.turnDispatches = turnDispatches;
  const activeTurns = new Map<string, ActiveTurn>();
  ctx.activeTurns = activeTurns;
  const sideAsks = new Map<string, AbortController>();
  ctx.sideAsks = sideAsks;
  const sessions = new Map<string, SessionContext>();
  ctx.sessions = sessions;
  const clientInstances = new Map<string, string>();
  ctx.clientInstances = clientInstances;
  const queue = new Map<
    string,
    {
      profileId?: string;
      receipt: JournalQueueReceipt;
      resumeAfterStop?: boolean;
      run?: () => Promise<void>;
      lease?: GenerationLease;
      releaseCustomization?: () => void;
      /** Releases what admission holds for this turn, once it ended. */
      forget?: () => void;
    }
  >();
  ctx.queue = queue;
  ctx.submitting = [];
  const visibleQueue = new Map<string, JournalQueueReceipt>();
  ctx.visibleQueue = visibleQueue;
  const recentTerminal = new Map<string, JournalQueueReceipt>();
  ctx.recentTerminal = recentTerminal;
  const childSnapshots = new Map<string, ChildWorkSnapshot>();
  ctx.childSnapshots = childSnapshots;
  /** What each running child says it is doing, by the child's session ID. */
  const childIntents = new Map<string, string>();
  ctx.childIntents = childIntents;
  ctx.childProgress = new Map();
  ctx.clientActivity = new Map();
  ctx.openedSessions = new Map();
  ctx.privateWork = new Map();
  ctx.olderClients = new Set();
  ctx.clientFolders = new Set();
  ctx.leftPrivate = new Map();
  ctx.sessionMoves = Promise.resolve();
  /** What each child's provider calls reported; kept after it ends. */
  const childUsage = createChildUsage();
  ctx.childUsage = childUsage;
  function indexQueue(receipt: JournalQueueReceipt): void {
    const key = JSON.stringify(receipt.scope);
    if (
      receipt.state === "queued" ||
      receipt.state === "running" ||
      receipt.state === "suspended"
    ) {
      visibleQueue.set(key, receipt);
      recentTerminal.delete(key);
    } else {
      visibleQueue.delete(key);
      recentTerminal.delete(key);
      recentTerminal.set(key, receipt);
      // A finished turn is only shown from here on. A child's row keeps its place.
      if (!receipt.enqueue.child) {
        queue.get(key)?.forget?.();
        queue.delete(key);
      }
      if (recentTerminal.size > 64) {
        const oldest = [...recentTerminal].reduce((a, b) =>
          BigInt(a[1].version) < BigInt(b[1].version) ? a : b,
        );
        recentTerminal.delete(oldest[0]);
      }
    }
  }
  /** The queue is served before any of its sessions is open, so their marks are read here. */
  async function learnPrivate(identity: EventHistoryIdentity): Promise<void> {
    if (ctx.privateWork.has(identity.sessionId)) return;
    if (parseSessionState(await ctx.journal.readSessionState(identity)).private === true)
      markPrivate(ctx, identity.sessionId);
  }
  async function restoreQueue(): Promise<void> {
    try {
      const identity = sessionIdentity(ctx.stateDirectory, "");
      let afterSequence: string | undefined;
      do {
        const page = await ctx.journal.pageQueue(identity, afterSequence);
        for (const receipt of page.receipts) {
          queue.set(JSON.stringify(receipt.scope), { receipt });
          indexQueue(receipt);
          await learnPrivate(receipt.scope.identity);
          const child = receipt.enqueue.child;
          if (child) {
            const { parent } = child.snapshot;
            await learnPrivate(parent.identity);
            joinPrivate(ctx, receipt.scope.identity.sessionId, parent.identity.sessionId);
            for (const snapshot of await ctx.journal.children.read(
              child.snapshot.parent.execution.runId,
            ))
              childSnapshots.set(snapshot.child.execution.runId, snapshot);
            joinPrivate(ctx, child.snapshot.child.execution.runId, parent.identity.sessionId);
          }
        }
        afterSequence = page.nextSequence;
      } while (afterSequence !== undefined);
      leavePrivate(ctx, ctx.privateWork.keys()); // their windows may return to this runtime
    } catch (error) {
      throw new Error("could not enumerate durable queue admissions", { cause: error });
    }
  }
  const mcpContextOperations = new Map<string, McpContextOperationOwner>();
  ctx.mcpContextOperations = mcpContextOperations;
  const retentionSettingsPath = join(ctx.stateDirectory, "original-retention.json");
  ctx.retentionSettingsPath = retentionSettingsPath;
  const originalCollector = createOriginalCollector({
    directory: join(ctx.stateDirectory, "originals"),
    journal: ctx.journal,
    ...(ctx.options.originalRetentionClock ? { now: ctx.options.originalRetentionClock } : {}),
    retentionDays: () => originalRetentionSettings(retentionSettingsPath).retentionDays,
    // A queued conversation can reference any predecessor, including across a restart.
    protectedNow: (scope) => {
      const context = mcpContextOperations.get(scope.identity.sessionId);
      if (
        context?.scope.identity.runtimeId === scope.identity.runtimeId &&
        context.scope.identity.historyId === scope.identity.historyId
      )
        return true;
      return (
        [...visibleQueue.values()].some(
          (receipt) =>
            receipt.scope.identity.runtimeId === scope.identity.runtimeId &&
            receipt.scope.identity.historyId === scope.identity.historyId &&
            receipt.scope.identity.sessionId === scope.identity.sessionId,
        ) ||
        [...activeTurns.values()].some(
          (turn) => turn.identity.sessionId === scope.identity.sessionId,
        )
      );
    },
  });
  ctx.originalCollector = originalCollector;
  const queueEpoch = randomUUID();
  ctx.queueEpoch = queueEpoch;
  ctx.queueCursor = 0n;
  /** A stop or a failed turn holds only its own session's queued messages. */
  const queuePauses = new Map<
    string,
    { readonly identity: EventHistoryIdentity; readonly reason: "stopped" | "blocked" }
  >();
  ctx.queuePauses = queuePauses;
  const pauseSession = (identity: EventHistoryIdentity, reason: "stopped" | "blocked") => {
    queuePauses.set(pauseKey(identity), { identity, reason });
  };
  ctx.pauseSession = pauseSession;
  /** The runtime-wide holds: a failed promotion with no known session, a detach, a quit. */
  const pauseAllSessions = () => {
    for (const entry of queue.values()) pauseSession(entry.receipt.scope.identity, "blocked");
    for (const { scope } of recentTerminal.values()) pauseSession(scope.identity, "blocked");
    for (const active of activeTurns.values()) pauseSession(active.identity, "blocked");
  };
  ctx.pauseAllSessions = pauseAllSessions;
  ctx.queuePolicies = new Map();
  ctx.queueBusy = false;
  const continueAfterStop = new Set<string>();
  ctx.continueAfterStop = continueAfterStop;
  ctx.wokenFor = new Map();
  ctx.arbitration = Promise.resolve();
  ctx.queueLocked = false;
  const committedPluginEvents: CommittedPluginEvent[] = [];
  ctx.committedPluginEvents = committedPluginEvents;
  const pluginOwners = new Map<string, Admitted>();
  ctx.pluginOwners = pluginOwners;
  const pluginSessions = new Map<
    string,
    {
      origin: CommittedPluginEvent["origin"];
      admittedConfig: PluginHostJson;
      context: Extract<PluginObserverInput["context"], { kind: "session" }>;
      workspaceIdentity: string;
    }
  >();
  ctx.pluginSessions = pluginSessions;
  const pluginAttachments = new Map<string, Set<string>>();
  ctx.pluginAttachments = pluginAttachments;
  /**
   * The profile a package reads. A draft this client edited that a save elsewhere has overtaken
   * is in conflict with the saved base: that is the draft's to resolve when it is saved, so the
   * package reads the saved profile instead of every command and panel refusing until restart.
   */
  function admitPluginConfig(connectionId: string, profileId: string) {
    const captured = ctx.profileCatalog.admitFollowingSaved(connectionId, profileId);
    return captured.status === "conflict"
      ? ctx.profileCatalog.admit(`saved-${connectionId}`, profileId)
      : captured;
  }
  function pluginConfigRevision(connectionId: string, profileId: string): string {
    const captured = admitPluginConfig(connectionId, profileId);
    if (captured.status !== "admitted") throw new Error("profile changed");
    return `sha256:${digest(
      JSON.stringify([
        profileId,
        captured.snapshot.revisions,
        captured.snapshot.profile.sections,
        ctx.skillSettingsStore.read().revision,
        ctx.workspaceOf(connectionId).identity,
      ]),
    )}`;
  }
  function pluginLayout(connectionId: string, profileId: string) {
    const captured = admitPluginConfig(connectionId, profileId);
    if (captured.status !== "admitted") throw new Error("profile changed");
    const layout = captured.snapshot.profile.sections.appearance.values["hostLayout"];
    if (layout === undefined) return [];
    if (!isPluginSlotSelections(layout)) throw new TypeError("invalid host layout");
    return layout;
  }
  ctx.portable = ctx.options.pluginRoute?.contributions
    ? new AttachmentContributions(
        ctx.options.pluginRoute.dispatcher,
        ctx.options.pluginRoute.contributions.presentation,
        ctx.options.pluginRoute.contributions.mode,
        pluginConfigRevision,
        pluginLayout,
        (delivery) => retainContribution(ctx.views, delivery),
        (connectionId) => ctx.workspaceOf(connectionId).identity,
      )
    : undefined;
}

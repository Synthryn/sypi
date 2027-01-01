import type { ModelControls } from "../../../../protocol/src/model-controls.ts";
import { randomUUID } from "node:crypto";
import type { RpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import { REMOVE } from "../../profiles/resolve.ts";
import type { CommittedPluginEvent } from "../../plugins/hooks.ts";
import { committedMessage } from "../../plugins/committed-text.ts";
import type {
  PluginObserverPhase,
  PluginObserverInput,
  PluginModelUsage,
  PluginCommittedMessage,
  PluginToolFinish,
} from "../../../../protocol/src/plugin-hooks-contract.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import type { PrivateRuntimeProvider } from "./types.ts";
import { providerBindingIdentity } from "./provider-binding.ts";
import type { SessionContext } from "./runtime-state.ts";
import { controlValue } from "./rpc-frames.ts";
import { withDefaultChildRoles } from "../../profiles/default-child-roles.ts";
import { profilePluginPackages } from "../../profiles/plugin-packages.ts";
import type { Admitted } from "./queued-execution.ts";
import { classifyUsageRequest } from "./session-state.ts";
import type { RuntimeContext, WindowContext } from "./context.ts";
import { runHostScope, shownSessionOf } from "./folder-owners.ts";
import { releaseIdleFolders } from "./folder-hosts.ts";
import { sessionFolder } from "./queue-folders.ts";
import { PluginRefusal } from "../../plugins/refusal.ts";

export class SavedPluginReconciliationError extends Error {
  constructor(cause: unknown) {
    super(
      `Profile changes were saved, but plugin reconciliation failed: ${cause instanceof Error ? cause.message : String(cause)}. Live plugin state may not match saved bindings; inspect plugin status before retrying.`,
      { cause },
    );
  }
}

export function installPluginSessions(ctx: RuntimeContext): void {
  ctx.sessionPluginEvent = sessionPluginEvent;
  ctx.trackSessionAttachment = trackSessionAttachment;
  ctx.rememberSession = rememberSession;
  ctx.sessionOfProfile = sessionOfProfile;
  ctx.windows = new Map();
  ctx.windowListeners = new Set();
  const entered = (connectionId: string, window: WindowContext) => {
    ctx.windows.set(connectionId, window);
    for (const listener of ctx.windowListeners) listener(window);
  };
  // A request still in flight after its connection closed must not bring the window back.
  ctx.enterWindow = (connectionId, session) => {
    const window = {
      session,
      generation: ++ctx.historySelectionGeneration,
      workspace: ctx.windows.get(connectionId)?.workspace,
    };
    if (ctx.isAttached(connectionId)) entered(connectionId, window);
    return window;
  };
  ctx.bindWindow = (connectionId, workspace) => {
    if (ctx.isAttached(connectionId))
      entered(connectionId, { ...ctx.windowOf(connectionId), workspace });
  };
  ctx.workspaceOf = (id) => ctx.windows.get(id)?.workspace ?? ctx.launchWorkspace;
  ctx.windowOf = (connectionId) =>
    ctx.windows.get(connectionId) ?? ctx.enterWindow(connectionId, ctx.seed);
  ctx.shownSessions = () => new Set([ctx.seed, ...[...ctx.windows.values()].map((w) => w.session)]);
  ctx.isShown = (current) =>
    current === ctx.seed || [...ctx.windows.values()].some((window) => window.session === current);
  ctx.publishPluginEvents = publishPluginEvents;
  ctx.pluginEvent = pluginEvent;
  ctx.setPluginLifecycle = setPluginLifecycle;

  if (!ctx.managedPlugins) setPluginLifecycle(ctx.options.pluginRoute !== undefined);
  let reconciling: Promise<void> | undefined;
  let reconcileAgain = false;
  const refreshPluginHosts = async () => {
    try {
      await ctx.managedPlugins?.refresh({ retainUnchangedHosts: true });
    } catch (error) {
      throw new SavedPluginReconciliationError(error);
    }
  };
  /** An explicit change waits for the background pass that follows the selected session, which holds the activation. */
  const reconcilePluginHosts = async () => {
    await reconciling?.catch(() => {});
    await refreshPluginHosts();
  };
  ctx.reconcilePluginHosts = reconcilePluginHosts;
  const persistedProfileChanged = async () => {
    try {
      await reconcilePluginHosts();
    } finally {
      ctx.publishSavedChange();
    }
  };
  ctx.persistedProfileChanged = persistedProfileChanged;
  /**
   * Starting, copying, importing or selecting a session must not depend on plugin hosts: the
   * profile change is already saved and the selection already moved, so a refused reconciliation
   * is reported (the log, and the refused activation in plugin status) and the change stands.
   * Throwing here leaves the client believing the switch failed while the runtime made it.
   */
  const reportReconciliation = (error: unknown): void => {
    if (!(error instanceof SavedPluginReconciliationError)) throw error;
    process.stderr.write(`sypi runtime: ${error.message} (${String(error.cause)})\n`);
  };
  /**
   * Hosts follow the selected session in the background: starting a package host costs about 100 ms
   * of CPU, so waiting for all of them would hold the switch for seconds. A switch that lands
   * while a pass runs is covered by one more pass.
   */
  ctx.reconcileSessionHosts = () => {
    if (reconciling) reconcileAgain = true;
    else {
      reconciling = (async () => {
        // Let the switch's own reply go out first; planning the hosts is itself a few hundred ms of work.
        await new Promise((next) => setImmediate(next));
        do {
          reconcileAgain = false;
          try {
            await refreshPluginHosts();
          } catch (error) {
            reportReconciliation(error);
            // Hosts that never got a turn within the bound try again instead of staying down.
            if (
              error instanceof SavedPluginReconciliationError &&
              error.cause instanceof PluginRefusal &&
              error.cause.kind === "activating"
            )
              reconcileAgain = true;
          }
          await releaseIdleFolders(ctx);
        } while (reconcileAgain && !ctx.closing);
      })().finally(() => {
        reconciling = undefined;
      });
    }
    return Promise.resolve();
  };
  ctx.settleSessionHosts = async () => {
    await reconciling;
  };
  ctx.sessionProfileChanged = async () => {
    await ctx.reconcileSessionHosts();
    ctx.publishSavedChange();
  };
  /**
   * A copy of a profile (a new session) keeps the packages enabled in it, so it also keeps the
   * capabilities their installs were approved for; without them every plugin effect is refused.
   */
  const copyPluginGrants = async (sourceId: string, copyId: string) => {
    const grants = (await ctx.journal.grants.read(sourceId)).grants.filter(
      (grant) => grant.family === "plugin" && grant.status === "active",
    );
    if (grants.length === 0) return;
    const target = await ctx.journal.grants.read(copyId);
    const consentId = randomUUID();
    await ctx.journal.grants.approve(
      grants.map((grant) => ({
        approvalId: randomUUID(),
        consentId,
        profileId: copyId,
        workspaceId:
          grant.scope.kind === "workspace" ? grant.scope.workspaceId : ctx.workspaceIdentity,
        incarnation: target.incarnation,
        expectedEpoch: target.epoch,
        userOrigin: "profile-copy",
        executionId: consentId,
        configRevision: `copied-from:${sourceId}`,
        operationDigest: grant.id,
        riskRevision: grant.id,
        scope: grant.scope,
        selector: grant.selector,
        grantId: randomUUID(),
        highRiskConfirmed: true,
      })),
      new Date().toISOString(),
    );
  };
  ctx.copyPluginGrants = copyPluginGrants;
  const applyBinding = (
    connectionId: string,
    profileId: string,
    credentialReference: string,
    modelReference: string,
    binding: PrivateRuntimeProvider,
    controls: ModelControls,
  ): boolean => {
    const draft = ctx.profileCatalog.getDraft(connectionId, profileId);
    if (!draft) return false;
    const authReferences = draft.sections.authReferences ?? {};
    // A package enabled before any model was chosen could not copy its suggested helpers then.
    const first = typeof authReferences.local?.["modelReference"] !== "string";
    const section = draft.sections.pluginConfiguration;
    let childWork: unknown = section?.local?.["hostChildWork"];
    if (first)
      for (const entry of profilePluginPackages(
        ctx.profileCatalog.resolve(connectionId, profileId),
      )) {
        const manifest =
          entry.enabled &&
          ctx.options.pluginManagement
            ?.list()
            .packages.find(
              (installed) =>
                installed.binding.manifest.identity.origin === entry.origin &&
                installed.binding.manifest.identity.id === entry.packageId,
            )?.binding.manifest;
        if (manifest)
          childWork = withDefaultChildRoles(
            childWork,
            manifest,
            { credentialReference, modelReference },
            ctx.filePolicy.grants
              .filter((grant) => grant.operations.includes("read"))
              .map(({ id }) => id),
          );
      }
    ctx.profileCatalog.updateDraft(connectionId, profileId, {
      ...draft.sections,
      ...(childWork === section?.local?.["hostChildWork"]
        ? {}
        : {
            pluginConfiguration: {
              ...section,
              local: { ...section?.local, hostChildWork: controlValue(childWork) },
            },
          }),
      authReferences: {
        ...authReferences,
        local: {
          ...authReferences.local,
          credentialReference,
          modelReference,
          providerChoice: { kind: "core", bindingId: providerBindingIdentity(binding) },
          modelControls: Object.keys(controls).length ? JSON.stringify(controls) : REMOVE,
        },
      },
    });
    return true;
  };
  ctx.applyBinding = applyBinding;
  function sessionPluginEvent(
    sessionId: string,
    phase:
      | "session.opened"
      | "session.attached"
      | "session.detached"
      | "session.closed"
      | "session.deleted",
  ): void {
    if (!ctx.pluginLifecycleActive || !ctx.options.pluginRoute?.events.hasConsumers) return;
    const captured = ctx.pluginSessions.get(sessionId);
    if (!captured) return;
    const scopes = [captured];
    // A host takes the events of its own profile and folder only, and the profile that loaded a
    // session may run none by now: what a deletion erases is also told as each shown session.
    if (phase === "session.deleted")
      for (const shown of ctx.shownSessions()) {
        const scope = ctx.pluginSessions.get(shown.identity.sessionId);
        if (
          scope &&
          !scopes.some(
            (other) =>
              other.origin.profileId === scope.origin.profileId &&
              other.workspaceIdentity === scope.workspaceIdentity,
          )
        )
          scopes.push(scope);
      }
    for (const { origin, admittedConfig, workspaceIdentity } of scopes)
      ctx.committedPluginEvents.push({
        origin,
        admittedConfig,
        workspaceIdentity,
        event: {
          phase,
          eventId: randomUUID(),
          revision: randomUUID(),
          outcome: "completed",
          relatedId: null,
          subject: { kind: "none" },
          context: captured.context,
        },
      });
    publishPluginEvents();
  }
  function trackSessionAttachment(
    connectionId: string,
    sessionId: string,
    encoded: RpcEnvelope,
  ): void {
    if (encoded.kind !== "response" || !("result" in encoded)) return;
    const activity = ctx.clientActivity.get(connectionId);
    if (activity) activity.sessionId = sessionId;
    if (!ctx.pluginLifecycleActive) return;
    let attached = ctx.pluginAttachments.get(connectionId);
    if (!attached) ctx.pluginAttachments.set(connectionId, (attached = new Set()));
    // A returned session replaces this connection's view, not another connection's attachment.
    for (const previous of attached) {
      if (previous === sessionId) continue;
      attached.delete(previous);
      sessionPluginEvent(previous, "session.detached");
    }
    if (!attached.has(sessionId)) {
      attached.add(sessionId);
      sessionPluginEvent(sessionId, "session.attached");
    }
  }
  function sessionOfProfile(profileId: string): SessionContext | undefined {
    return (
      shownSessionOf(ctx, profileId) ??
      [...ctx.sessions.values()].findLast(
        ({ profile, state }) => profile.id === profileId && state.private !== true,
      )
    );
  }
  function rememberSession(current: SessionContext): void {
    ctx.sessions.set(current.identity.sessionId, current);
    if (!ctx.pluginLifecycleActive) return;
    if (!ctx.pluginSessions.has(current.identity.sessionId)) {
      ctx.pluginSessions.set(current.identity.sessionId, {
        admittedConfig: controlValue(current.profile) as PluginHostJson,
        origin: {
          profileId: current.execution.profileId,
          configRevision: current.execution.configRevision,
          submissionId: null,
        },
        context: { kind: "session", ...current.identity },
        workspaceIdentity: sessionFolder(ctx, current.identity.sessionId),
      });
      sessionPluginEvent(current.identity.sessionId, "session.opened");
    }
  }
  function publishPluginEvents(): void {
    if (!ctx.options.pluginRoute || ctx.queueLocked) return;
    for (const event of ctx.committedPluginEvents.splice(0))
      ctx.options.pluginRoute.events.publish(event);
  }
  function pluginEvent(
    admitted: Admitted,
    phase: PluginObserverPhase,
    outcome: PluginObserverInput["outcome"],
    relatedId: string | null = null,
    revision = admitted.admission.sequence,
    usage?: PluginModelUsage,
    message?: PluginCommittedMessage,
    tool?: PluginToolFinish,
  ): void {
    if (!ctx.pluginLifecycleActive || !ctx.options.pluginRoute?.events.hasConsumers) return;
    const { scope } = admitted.admission;
    // Plugins serve every window, so none is told that a private session has a message waiting.
    if (
      (phase === "run.admitted" || phase === "message.admitted") &&
      ctx.privateWork.has(scope.identity.sessionId)
    )
      return;
    const value: CommittedPluginEvent = {
      admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
      origin: {
        profileId: admitted.admission.profileId,
        configRevision: admitted.execution.configRevision,
        submissionId: scope.submissionId,
      },
      workspaceIdentity: runHostScope(ctx, admitted).workspaceIdentity,
      event: {
        phase,
        eventId: randomUUID(),
        revision,
        outcome,
        relatedId,
        subject: { kind: "none" },
        context: {
          kind: "operation",
          scope: {
            ...scope.identity,
            ...admitted.execution,
            operationId: scope.submissionId,
          },
        },
        ...(usage ? { usage } : {}),
        ...(message ? { message } : {}),
        ...(tool ? { tool } : {}),
      },
    };
    ctx.options.pluginRoute.events.commit(value);
    if (phase === "approval.resolved") {
      for (let index = ctx.committedPluginEvents.length - 1; index >= 0; index--) {
        const pending = ctx.committedPluginEvents[index];
        if (!pending) continue;
        if (
          (pending.event.phase === "approval.waiting" || pending.event.phase === "run.blocked") &&
          pending.event.relatedId === relatedId &&
          JSON.stringify(pending.event.context) === JSON.stringify(value.event.context)
        )
          ctx.committedPluginEvents.splice(index, 1);
      }
    }
    ctx.committedPluginEvents.push(value);
    publishPluginEvents();
  }
  function setPluginLifecycle(active: boolean): void {
    if (active === ctx.pluginLifecycleActive) return;
    ctx.pluginLifecycleActive = active;
    if (!active) {
      Object.assign(ctx.journal, ctx.durableJournal);
      ctx.pluginSessions.clear();
      ctx.pluginAttachments.clear();
      ctx.pluginOwners.clear();
      ctx.committedPluginEvents.length = 0;
      return;
    }
    const durable = ctx.durableJournal;
    const messages = new WeakMap<Admitted, Set<string>>();
    const wrapped: typeof ctx.journal = {
      ...durable,
      async recordIntent(scope, effectId, operation) {
        const receipt = await durable.recordIntent(scope, effectId, operation);
        const owner = ctx.pluginOwners.get(JSON.stringify(scope));
        if (receipt.created && owner && classifyUsageRequest(effectId))
          pluginEvent(owner, "model.requested", "pending", effectId, receipt.sequence);
        return receipt;
      },
      async recordResult(scope, effectId, outcome) {
        const receipt = await durable.recordResult(scope, effectId, outcome);
        const owner = ctx.pluginOwners.get(JSON.stringify(scope));
        if (receipt.created && owner)
          pluginEvent(
            owner,
            classifyUsageRequest(effectId)
              ? "model.completed"
              : outcome === "completed"
                ? "tool.completed"
                : "tool.failed",
            outcome === "completed"
              ? "completed"
              : outcome === "cancelled"
                ? "cancelled"
                : "failed",
            effectId,
            receipt.sequence,
          );
        return receipt;
      },
      conversation: {
        ...durable.conversation,
        async appendRecord(input) {
          const record = await durable.conversation.appendRecord(input);
          const owner = ctx.pluginOwners.get(
            JSON.stringify({
              identity: input.identity,
              clientId: input.clientId,
              submissionId: input.submissionId,
            }),
          );
          if (owner && record.kind !== "tool-result") {
            let seen = messages.get(owner);
            if (!seen) {
              seen = new Set();
              messages.set(owner, seen);
            }
            if (!seen.has(record.sequence)) {
              seen.add(record.sequence);
              pluginEvent(
                owner,
                "message.committed",
                "completed",
                record.recordId,
                record.sequence,
                undefined,
                (record.kind === "user-message" || record.kind === "assistant-message") &&
                  ctx.options.pluginRoute?.events.wantsCommittedText()
                  ? committedMessage(
                      record.kind === "user-message" ? "user" : "assistant",
                      record.content,
                      (text) => ctx.redactor.text("transcript", text),
                    )
                  : undefined,
              );
            }
          }
          return record;
        },
      },
    };
    Object.assign(ctx.journal, wrapped);
  }
}

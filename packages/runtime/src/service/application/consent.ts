import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { markDeniedByPerson, type PluginConsentTarget } from "../../plugins/dispatch-effects.ts";
import { reapStaleSessions, sessionRegistryDirectory } from "../../commands/session-registry.ts";
import { chosenContextWindow } from "../../providers/_shared/model-controls.ts";
import { createContextControl } from "../context-control.ts";
import { isDeepStrictEqual } from "node:util";
import {
  createGrantRoutes,
  createGrantService,
  type GrantService,
  commandApprovalConsent,
  fileConsentSelectors,
} from "../grants.ts";
import type { CommandAction } from "../../commands/command-review.ts";
import { commandApprovalSummary } from "../../commands/command-summary.ts";
import { channelSummary } from "../approval-preview.ts";
import { ApprovalReviews } from "../approval-review.ts";
import { originalRetentionSettings } from "../../artifacts/retention.ts";
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import type { JournalScope } from "../../storage/journal.ts";
import {
  type RuntimeCommandApprovalPrompt,
  type RuntimeCommandSettingsSummary,
  type RuntimeCommandApprovalOptions,
} from "../../sessions/command-execution.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileWriteApprovalRequest,
} from "../../tools/managed-files/types.ts";

import type { EffectBackendContext } from "../../plugins/effects.ts";
import type {
  PendingApproval,
  PendingCommandApproval,
  ManagedFileApprovalDecision,
  RuntimeApprovalRequest,
  SessionContext,
} from "./runtime-state.ts";
import type {
  PrivateRuntimeApprovalOperation,
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "./types.ts";
import { digest, notify, controlValue } from "./rpc-frames.ts";
import {
  encodeApprovalBinding,
  publicApproval,
  commandApprovalTarget,
  approvalPrincipal,
} from "./approval-encoding.ts";
import { sameExecution } from "../../sessions/command-result.ts";
import { appendEvent, sessionIdentity } from "./session-state.ts";
import type { RuntimeContext } from "./context.ts";
import { joinPrivate, knownTo } from "./private-work.ts";
import {
  addedRootsIn,
  commandOwnerIn,
  legacyProfileIdOf,
  revokedCommandSources,
} from "./folder-owners.ts";

/** An approval "for this session" belongs to that session alone, even where another shares its profile. */
export const sessionCommandKey = (sessionId: string, action: CommandAction) =>
  JSON.stringify([
    sessionId,
    action.executable,
    action.argv,
    action.cwd,
    digest(
      JSON.stringify(Object.entries(action.environment).toSorted(([a], [b]) => a.localeCompare(b))),
    ),
  ]);

/** The session a run belongs to: control runs (shell, MCP) carry their own record apart from it. */
const ownerOf = (active: { readonly session: SessionContext; readonly sessionId?: string }) =>
  active.sessionId ?? active.session.identity.sessionId;

export async function installConsent(ctx: RuntimeContext): Promise<void> {
  ctx.requestPluginConsent = requestPluginConsent;
  ctx.cancelMcpConnectionRequests = cancelMcpConnectionRequests;

  const pendingApprovals = new Map<string, PendingApproval>();
  ctx.pendingApprovals = pendingApprovals;
  const approvalReviews = new ApprovalReviews();
  ctx.approvalReviews = approvalReviews;
  const pendingCommandApprovals = new Map<string, PendingCommandApproval>();
  ctx.pendingCommandApprovals = pendingCommandApprovals;
  const commandConsentActions = new Map<string, CommandAction>();
  ctx.commandConsentActions = commandConsentActions;
  const commandConsentSessions = new Map<string, string>();
  ctx.commandConsentSessions = commandConsentSessions;
  const commandDenialNotes = new Map<string, string>();
  ctx.commandDenialNotes = commandDenialNotes;
  /** Commands the user allowed for the rest of the open session: exact action only, memory only. */
  const sessionCommandGrants = new Set<string>();
  ctx.sessionCommandGrants = sessionCommandGrants;
  const pendingMcpApprovals: RuntimeContext["pendingMcpApprovals"] = new Map();
  ctx.pendingMcpApprovals = pendingMcpApprovals;
  const pendingPluginApprovals = new Map<
    string,
    {
      target: PluginConsentTarget;
      settle(approved: boolean, byPerson?: boolean): void;
    }
  >();
  ctx.pendingPluginApprovals = pendingPluginApprovals;
  function requestPluginConsent(
    target: PluginConsentTarget,
    context: EffectBackendContext,
  ): Promise<boolean> {
    return ctx.runTools.awaitingApproval(target.execution.runId, askPluginConsent(target, context));
  }
  async function askPluginConsent(
    target: PluginConsentTarget,
    context: EffectBackendContext,
  ): Promise<boolean> {
    if (ctx.closing || context.signal.aborted) return false;
    // What is asked names a run only: a command's own, or none when an event of the session led to it.
    const { runId, identity } = context.occurrence;
    const from = identity?.sessionId ?? runId;
    if (from) joinPrivate(ctx, target.approvalId, from);
    return await new Promise<boolean>((resolveConsent) => {
      const settle = (approved: boolean, byPerson = false) => {
        if (byPerson && !approved) markDeniedByPerson(context);
        context.signal.removeEventListener("abort", abort);
        pendingPluginApprovals.delete(target.approvalId);
        ctx.updateIdle();
        notify(ctx.fanout, "runtime.plugin.approval.resolved", {
          approval: {
            approvalId: target.approvalId,
            execution: target.execution,
            binding: target.target.binding,
          },
          decision: approved ? "approved" : "denied",
        });
        resolveConsent(approved);
      };
      const abort = () => settle(false);
      context.signal.addEventListener("abort", abort, { once: true });
      pendingPluginApprovals.set(target.approvalId, { target: structuredClone(target), settle });
      ctx.updateIdle();
      notify(ctx.fanout, "runtime.plugin.approval.pending", target.target);
    });
  }
  const legacyProfileId = legacyProfileIdOf(ctx.workspaceIdentity);
  ctx.legacyProfileId = legacyProfileId;
  const grantService = createGrantService({
    store: ctx.journal.grants,
    workspaceId: ctx.workspaceIdentity,
    legacyProfileId,
    notify: (method, value) => notify(ctx.fanout, method, value),
    fence: (profileId, family) => {
      for (const pending of pendingPluginApprovals.values())
        if (pending.target.execution.profileId === profileId) pending.settle(false);
      for (const active of ctx.activeTurns.values())
        if (active.execution.profileId === profileId) active.controller.abort();
      for (const entry of ctx.approvalRecords.values()) {
        if (!entry.receipt && entry.execution.profileId === profileId) entry.settle("denied");
      }
      // No time limit ends a stdio server started under a command grant, so revoking one stops them.
      if (family === "command") for (const mcp of ctx.folderMcp.values()) mcp.stopStdio(profileId);
    },
  });
  ctx.grantService = grantService;
  // A reusable grant is offered for the folder of the run that asked; approvals with no folder are
  // the launch folder's.
  const offeredIn = (approvalId: string): GrantService => {
    const mcp = pendingMcpApprovals.get(approvalId);
    if (mcp) return mcp.folder.grants;
    const folder = (pendingApprovals.get(approvalId) ?? pendingCommandApprovals.get(approvalId))
      ?.folder;
    const workspace = [...ctx.workspaces.values()].find(
      (open) => open.directory === folder && open !== ctx.launchWorkspace,
    );
    return workspace
      ? grantService.forWorkspace(workspace.identity, legacyProfileIdOf(workspace.identity))
      : grantService;
  };
  const starterProfiles = new Map<string, "General" | "Review" | "Planning">();
  ctx.starterProfiles = starterProfiles;
  const grantRoutes = createGrantRoutes({
    service: { ...grantService, offers: (target) => offeredIn(target.approvalId).offers(target) },
    file: (target) => {
      const supplied = encodeApprovalBinding(target);
      const pending = supplied && pendingApprovals.get(supplied.approvalId);
      if (
        !supplied ||
        !pending ||
        JSON.stringify(publicApproval(supplied.approvalId, pending.request, ctx.redactor)) !==
          JSON.stringify(supplied)
      )
        return undefined;
      const refreshOwner = ctx.packageSubmissions.get(
        pending.request.target.journalScope.submissionId,
      )?.owner;
      return {
        approvalId: supplied.approvalId,
        target: supplied,
        execution: pending.request.target.execution,
        ...(refreshOwner ? { refreshOwner } : {}),
        selectors: fileConsentSelectors(pending.request.operation, pending.request.target.path),
        ...(pending.request.target.addedRoot === true
          ? {
              persistentUnavailableReason:
                "Persistent consent is unavailable for added directories; each file call asks.",
            }
          : {}),
      };
    },
    command: (target) => {
      const supplied = commandApprovalTarget(target);
      const pending = supplied && pendingCommandApprovals.get(supplied.approvalId);
      const action = supplied && commandConsentActions.get(supplied.approvalId);
      const record = supplied && ctx.approvalRecords.get(supplied.approvalId);
      if (
        !supplied ||
        !pending ||
        !action ||
        !record ||
        JSON.stringify(record.target) !== JSON.stringify(controlValue(supplied))
      )
        return undefined;
      return {
        approvalId: supplied.approvalId,
        target: supplied,
        execution: pending.request.execution,
        ...commandApprovalConsent(
          action,
          pending.request.action,
          pending.folder,
          pending.isolatedRoot,
        ),
      };
    },
    plugin: (target) => {
      if (!isRecord(target) || typeof target["approvalId"] !== "string") return undefined;
      const pending = pendingPluginApprovals.get(target["approvalId"]);
      return pending && isDeepStrictEqual(pending.target.target, structuredClone(target))
        ? structuredClone(pending.target)
        : undefined;
    },
    mcp: (target) => {
      if (
        !target ||
        typeof target !== "object" ||
        !("approvalId" in target) ||
        typeof target.approvalId !== "string"
      )
        return undefined;
      const pending = pendingMcpApprovals.get(target.approvalId)?.target;
      return pending && isDeepStrictEqual(structuredClone(pending.target), target)
        ? structuredClone(pending)
        : undefined;
    },
    isPending: (approvalId) => {
      if (pendingPluginApprovals.has(approvalId)) return true;
      const entry = ctx.approvalRecords.get(approvalId);
      if (
        entry &&
        isRecord(entry.target) &&
        isRecord(entry.target["selector"]) &&
        (entry.target["selector"]["family"] === "mcp" ||
          entry.target["selector"]["family"] === "mcp-context") &&
        !pendingMcpApprovals.has(approvalId)
      )
        return false;
      return entry !== undefined && entry.receipt === undefined;
    },
    profileAvailable: (profileId) =>
      ctx.profileCatalog.loadProfile(profileId)?.status === "available",
    commit: (approvalId, target, decision) => {
      const pending = pendingPluginApprovals.get(approvalId);
      // The grant service has already committed and verified this exact receipt, including retries.
      if (
        isRecord(target) &&
        isRecord(target["selector"]) &&
        target["selector"]["family"] === "plugin"
      ) {
        if (pending && isDeepStrictEqual(pending.target.target, structuredClone(target)))
          pending.settle(decision === "approved", decision === "denied");
        return Promise.resolve();
      }
      return ctx.commitApproval(approvalId, controlValue(target), decision);
    },
  });
  ctx.grantRoutes = grantRoutes;
  if (ctx.managedPlugins && ctx.options.pluginManagement) {
    const startupProfileId = ctx.startupProfileId;
    ctx.options.pluginManagement.migrateProfiles(startupProfileId, (origin, packageId) =>
      ctx.setProfilePackage(startupProfileId, origin, packageId, true),
    );
  }
  if (ctx.managedPlugins && ctx.options.pluginManagement)
    await ctx.managedPlugins.initialize(
      ctx.options.pluginManagement
        .list()
        .packages.filter((item) => !item.enabled)
        .map(({ binding }) => ({
          origin: binding.manifest.identity.origin,
          id: binding.manifest.identity.id,
        })),
    );
  ctx.options.pluginRoute?.bindConsent?.(grantService.enforcement, requestPluginConsent);
  /** A committed compaction leaves a durable marker in the session's transcript. */
  function recordCompaction(value: unknown): void {
    if (
      !isRecord(value) ||
      value["state"] !== "committed" ||
      typeof value["summary"] !== "string" ||
      value["summary"] === "" ||
      typeof value["profileId"] !== "string" ||
      typeof value["requestId"] !== "string" ||
      typeof value["sessionId"] !== "string"
    )
      return;
    const turn = [...ctx.activeTurns.values()].find(
      (active) => active.execution.runId === value["runId"],
    );
    const offer = isRecord(value["offer"]) ? value["offer"] : undefined;
    const plan = offer && isRecord(offer["plan"]) ? offer["plan"] : undefined;
    try {
      ctx.views.saveMarker(
        // A helper agent's summary belongs to its own session, not to one a window shows.
        turn?.session.identity ?? sessionIdentity(ctx.stateDirectory, value["sessionId"]),
        {
          id: `compaction-${value["requestId"]}`,
          profileId: value["profileId"],
          submissionId: turn?.submissionId ?? null,
          replaced: Array.isArray(plan?.["sourceSequences"]) ? plan["sourceSequences"].length : 0,
          summary: value["summary"].slice(0, 65_536),
        },
      );
    } catch {
      // The marker is a transcript convenience; failing to save it never affects the compaction.
    }
  }
  const contextControl = createContextControl({
    journal: ctx.journal,
    providers: ctx.providers,
    publish: (method, value) => {
      notify(ctx.fanout, method, value);
      if (method === "runtime.context.changed") recordCompaction(value);
      if (method !== "runtime.context.consent.pending" || !isRecord(value)) return;
      const target = value["target"];
      if (!isRecord(target)) return;
      const owner = [...ctx.pluginOwners.values()].find(
        (admitted) =>
          admitted.execution.runId === target["runId"] &&
          admitted.admission.profileId === target["profileId"],
      );
      if (owner && typeof target["planId"] === "string")
        ctx.pluginEvent(owner, "compaction.waiting", "pending", target["planId"]);
    },
    originalsDirectory: join(ctx.stateDirectory, "originals"),
    retentionDays: () => originalRetentionSettings(ctx.retentionSettingsPath).retentionDays,
    readsImages: (model, admitted) =>
      ctx.accounts.readsImages(
        ctx.activeTurns.get(admitted.admission.scope.submissionId)?.provider.providerId,
        model,
      ),
    chosenWindow: (provider) =>
      chosenContextWindow(provider, ctx.requestTuning, (model) =>
        ctx.accounts.supportedWindow(provider.providerId, model),
      ).window,
    listedWindow: (provider) =>
      ctx.accounts.supportedWindow(provider.providerId, provider.selection.model),
    learnWindow: (provider) =>
      ctx.accounts.learnWindow(provider.credentialReference, provider.selection.model),
  });
  ctx.contextControl = contextControl;
  ctx.options.pluginRoute?.dispatcher.bindToolConsent(
    grantService.enforcement,
    requestPluginConsent,
  );
  const approvalChannels = new Map<
    string,
    { readonly sendFrame: (frame: Uint8Array) => boolean; readonly signal: AbortSignal }
  >();
  ctx.approvalChannels = approvalChannels;
  const commandApprovalChannels = new Map<
    string,
    {
      readonly sendFrame: (frame: Uint8Array) => boolean;
      readonly signal: AbortSignal;
      readonly scope: JournalScope;
    }
  >();
  ctx.commandApprovalChannels = commandApprovalChannels;
  // Commands and jobs a killed predecessor left running have no one to answer to.
  void reapStaleSessions(sessionRegistryDirectory(ctx.stateDirectory)).catch(() => 0);
  ctx.revokedCommandSources = await revokedCommandSources(ctx);
  const commandExecution = await commandOwnerIn(ctx, ctx.workspaceDirectory, legacyProfileId);
  ctx.commandExecution = commandExecution;
  const commandModes = new Map<string, RuntimeCommandApprovalOptions["mode"]>();
  ctx.commandModes = commandModes;
  for (const profile of ctx.profileCatalog.listProfiles()) {
    const authority = await ctx.journal.grants.read(profile.id);
    commandModes.set(
      profile.id,
      authority.commandApprovalMode ?? ctx.options.commandPolicy?.approval?.mode ?? "always-ask",
    );
  }
  const commandApprovalOptionsFor = (profileId: string): RuntimeCommandApprovalOptions =>
    commandExecution.approvalOptions({
      ...ctx.options.commandPolicy?.approval,
      mode: commandModes.get(profileId) ?? "always-ask",
    });
  ctx.commandApprovalOptionsFor = commandApprovalOptionsFor;
  const commandApprovalSettingsSnapshot = (profileId: string): RuntimeCommandSettingsSummary =>
    commandExecution.settingsSummary(commandApprovalOptionsFor(profileId));
  ctx.commandApprovalSettingsSnapshot = commandApprovalSettingsSnapshot;
  const pendingApprovalSnapshot = (connectionId: string): PrivateRuntimeApproval | undefined => {
    const known = knownTo(ctx, connectionId);
    for (const [approvalId, pending] of pendingApprovals) {
      if (!known(pending.request.target.journalScope.identity.sessionId)) continue;
      return publicApproval(approvalId, pending.request, ctx.redactor);
    }
    return undefined;
  };
  ctx.pendingApprovalSnapshot = pendingApprovalSnapshot;
  const pendingCommandApprovalSnapshot = (
    connectionId: string,
  ): PrivateRuntimeCommandApproval | undefined => {
    const known = knownTo(ctx, connectionId);
    for (const { request } of pendingCommandApprovals.values())
      if (known(request.execution.runId)) return request;
    return undefined;
  };
  ctx.pendingCommandApprovalSnapshot = pendingCommandApprovalSnapshot;
  const fileApprovalCeiling = (
    target: Pick<
      ManagedFileApprovalRequest,
      "grantId" | "resourcePath" | "ceilingGrantId" | "workspaceRoot" | "addedRoot"
    >,
    operation: PrivateRuntimeApprovalOperation,
    folder: string,
  ): string | undefined => {
    if (!target.grantId.startsWith("consent:")) return target.grantId;
    // The tool names the grant it actually used (e.g. a Skill's admitting grant).
    if (target.ceilingGrantId !== undefined) return target.ceilingGrantId;
    const permission = operation === "read" ? "read" : operation === "edit" ? "edit" : "write";
    return ctx.filePolicy.grants.find((grant) => {
      const directory = resolve(
        target.addedRoot === true ? target.workspaceRoot : folder,
        grant.directory,
      );
      return (
        grant.operations.includes(permission) &&
        (target.resourcePath === directory || target.resourcePath.startsWith(`${directory}${sep}`))
      );
    })?.id;
  };
  ctx.fileApprovalCeiling = fileApprovalCeiling;
  /** The physical roots added to the workspace, as every session there sees them now. */
  ctx.addedRoots = addedRootsIn(ctx, ctx.workspaceDirectory, ctx.workspaceDirectories);
  const requestApproval = (
    target: ManagedFileApprovalRequest | ManagedFileWriteApprovalRequest,
    operation: PrivateRuntimeApprovalOperation,
    folder: string,
    signal?: AbortSignal,
  ): Promise<ManagedFileApprovalDecision | undefined> =>
    ctx.runTools.awaitingApproval(
      target.execution.runId,
      askFileApproval(target, operation, folder, signal),
    );
  ctx.requestApproval = requestApproval;
  const askFileApproval = (
    target: ManagedFileApprovalRequest | ManagedFileWriteApprovalRequest,
    operation: PrivateRuntimeApprovalOperation,
    folder: string,
    signal?: AbortSignal,
  ): Promise<ManagedFileApprovalDecision | undefined> => {
    const selectedProvider = [...ctx.activeTurns.values()].find(
      (active) => active.execution.runId === target.execution.runId,
    )?.provider;
    const principal = approvalPrincipal(selectedProvider);
    if (!principal) return Promise.resolve(undefined);
    const request: RuntimeApprovalRequest = Object.freeze({ operation, principal, target });
    return new Promise((resolveApproval, rejectApproval) => {
      const channel = approvalChannels.get(target.execution.runId);
      const ceiling = fileApprovalCeiling(target, operation, folder);
      if (
        !channel ||
        channel.signal.aborted ||
        signal?.aborted ||
        !ceiling ||
        ctx.revokedFileGrantIds.has(ceiling)
      ) {
        resolveApproval(undefined);
        return;
      }
      const approvalId = randomUUID();
      const projected = publicApproval(approvalId, request, ctx.redactor);
      const abort = () => {
        void ctx
          .serializeQueue(async () => {
            await ctx.commitApproval(approvalId, controlValue(projected), "denied");
          })
          .catch(rejectApproval);
      };
      pendingApprovals.set(approvalId, {
        request,
        replacementDigest: projected.replacementDigest,
        folder,
        resolve: resolveApproval,
      });
      const active = [...ctx.activeTurns.values()].find((turn) =>
        sameExecution(turn.execution, target.execution),
      );
      if (!active) {
        pendingApprovals.delete(approvalId);
        resolveApproval(undefined);
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
      ctx.approvalRecords.set(approvalId, {
        scope: target.journalScope,
        session: active.session,
        execution: active.execution,
        target: controlValue(projected),
        settle: (decision) => {
          pendingApprovals.delete(approvalId);
          signal?.removeEventListener("abort", abort);
          const kept = approvalReviews.take(approvalId);
          resolveApproval(
            decision === "approved"
              ? {
                  approvalId,
                  approvalBinding: projected.approvalBinding,
                  ...(kept === undefined
                    ? {}
                    : { selected: { replacement: kept.replacement, review: kept.review } }),
                }
              : undefined,
          );
        },
      });
      appendEvent(
        active.session,
        {
          kind: "approval.waiting",
          approvalId,
          submissionId: active.submissionId,
          clientId: target.journalScope.clientId,
          execution: active.execution,
        },
        ctx.fanout,
      );
      const owner = ctx.pluginOwners.get(JSON.stringify(target.journalScope));
      if (owner) {
        ctx.pluginEvent(owner, "approval.waiting", "pending", approvalId);
        ctx.pluginEvent(owner, "run.blocked", "pending", approvalId);
      }
      notify(ctx.fanout, "runtime.approval.pending", projected);
      const named = channelSummary(`${operation} ${request.target.path}`, ctx.redactor);
      ctx.managedPlugins?.channels?.offerApproval({
        submissionId: target.journalScope.submissionId,
        approvalId,
        summary: named.summary,
        // What a file holds stays on this machine, so a change can only be reviewed here.
        partial: named.partial || operation !== "read",
      });
      ctx.publishQueue();
    });
  };
  const mcpConnectionRequests = new Map<string, Set<AbortController>>();
  ctx.mcpConnectionRequests = mcpConnectionRequests;
  function cancelMcpConnectionRequests(connectionId?: string): void {
    for (const [owner, controllers] of mcpConnectionRequests) {
      if (connectionId !== undefined && owner !== connectionId) continue;
      for (const controller of controllers)
        controller.abort(new Error("MCP connection requester closed or runtime is shutting down"));
    }
    for (const operation of ctx.mcpContextOperations.values()) {
      if (connectionId === undefined || operation.connectionId === connectionId)
        operation.controller.abort(
          new Error("MCP context requester closed or runtime is shutting down"),
        );
    }
  }
  const mcpCommandOperations: RuntimeContext["mcpCommandOperations"] = new Map();
  ctx.mcpCommandOperations = mcpCommandOperations;
  const requestCommandApproval = (
    prompt: RuntimeCommandApprovalPrompt,
    consentAction: CommandAction,
    folder = ctx.workspaceDirectory,
  ) =>
    ctx.runTools.awaitingApproval(
      prompt.execution.runId,
      askCommandApproval(prompt, consentAction, folder),
    );
  ctx.requestCommandApproval = requestCommandApproval;
  const askCommandApproval = (
    prompt: RuntimeCommandApprovalPrompt,
    consentAction: CommandAction,
    folder: string,
  ): Promise<{
    readonly status: "approved" | "denied";
    readonly binding: string;
    readonly approvalId?: string;
    readonly note?: string;
  }> =>
    new Promise((resolveDecision) => {
      const channel = commandApprovalChannels.get(prompt.execution.runId);
      const denied = { status: "denied" as const, binding: prompt.bindings.decision };
      if (!channel || channel.signal.aborted) {
        resolveDecision(denied);
        return;
      }
      const active =
        [...ctx.activeTurns.values()].find((turn) =>
          sameExecution(turn.execution, prompt.execution),
        ) ?? mcpCommandOperations.get(prompt.execution.runId);
      // Allowed for this session: the exact same action runs again without asking.
      if (
        active &&
        prompt.personMustDecide === undefined &&
        !prompt.action["redacted"] &&
        !prompt.action["truncated"] &&
        sessionCommandGrants.has(sessionCommandKey(ownerOf(active), consentAction))
      ) {
        resolveDecision({
          status: "approved",
          binding: prompt.bindings.decision,
          approvalId: randomUUID(),
        });
        return;
      }
      const { isolatedRoot, ...visible } = prompt;
      const request: PrivateRuntimeCommandApproval = Object.freeze({
        ...visible,
        approvalId: randomUUID(),
      });
      commandConsentActions.set(request.approvalId, consentAction);
      if (active) commandConsentSessions.set(request.approvalId, ownerOf(active));
      pendingCommandApprovals.set(request.approvalId, {
        request,
        ...(isolatedRoot !== undefined && { isolatedRoot }),
        folder,
        resolve: resolveDecision,
      });
      if (!active) {
        pendingCommandApprovals.delete(request.approvalId);
        resolveDecision(denied);
        return;
      }
      ctx.approvalRecords.set(request.approvalId, {
        scope: channel.scope,
        session: active.session,
        execution: active.execution,
        target: controlValue({
          approvalId: request.approvalId,
          callId: request.callId,
          execution: request.execution,
          binding: request.bindings.decision,
        }),
        settle: (decision) => {
          pendingCommandApprovals.delete(request.approvalId);
          commandConsentActions.delete(request.approvalId);
          commandConsentSessions.delete(request.approvalId);
          const note = commandDenialNotes.get(request.approvalId);
          commandDenialNotes.delete(request.approvalId);
          notify(ctx.fanout, "runtime.command.approval.resolved", {
            approval: {
              approvalId: request.approvalId,
              callId: request.callId,
              execution: request.execution,
              binding: request.bindings.decision,
            },
            decision,
          });
          resolveDecision({
            status: decision === "approved" ? "approved" : "denied",
            binding: prompt.bindings.decision,
            approvalId: request.approvalId,
            ...(decision !== "approved" && note !== undefined ? { note } : {}),
          });
        },
      });
      appendEvent(
        active.session,
        {
          kind: "approval.waiting",
          approvalId: request.approvalId,
          submissionId: active.submissionId,
          clientId: channel.scope.clientId,
          execution: active.execution,
        },
        ctx.fanout,
      );
      const owner = ctx.pluginOwners.get(JSON.stringify(channel.scope));
      if (owner) {
        ctx.pluginEvent(owner, "approval.waiting", "pending", request.approvalId);
        ctx.pluginEvent(owner, "run.blocked", "pending", request.approvalId);
      }
      notify(ctx.fanout, "runtime.command.approval.pending", request);
      const offered = channelSummary(
        commandApprovalSummary(consentAction, ctx.workspaceDirectory),
        ctx.redactor,
      );
      const partial =
        offered.partial || Boolean(prompt.action["redacted"] || prompt.action["truncated"]);
      ctx.managedPlugins?.channels?.offerApproval({
        submissionId: channel.scope.submissionId,
        approvalId: request.approvalId,
        // The action's own masking finds secrets the words alone do not show, so none of them go out.
        summary: partial ? "run a command" : offered.summary,
        partial,
      });
      ctx.publishQueue();
    });
}

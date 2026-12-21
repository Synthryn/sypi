import { withEffortMemory } from "../../providers/_shared/effort-support.ts";
import { deliverChildResult } from "./child-delivery.ts";
import type { HostScope } from "../../plugins/dispatch.ts";
import { randomUUID } from "node:crypto";
import { SessionHistoryPages } from "../../sessions/history-pages.ts";
import { bindRequestTransforms } from "../../plugins/request-transforms.ts";
import { dialectReasoning, type ModelRole } from "../../../../protocol/src/model-controls.ts";
import {
  providerFamily,
  withModelControls,
  withRequestTuning,
} from "../../providers/_shared/model-controls.ts";
import { RuntimeChildWork } from "../../sessions/child-work.ts";
import { DEFAULT_CHILD_SETTINGS } from "./child-work-policy.ts";
import { ChildWorktrees, type ChildWorktreeLeftover } from "../../sessions/child-worktree.ts";
import { ProviderPermits } from "../../sessions/provider-permits.ts";
import {
  DEFAULT_STREAM_STALL,
  DEFAULT_TRANSIENT_RETRY,
} from "../../providers/_shared/transient-retry.ts";
import { resolveChildWork } from "../../profiles/child-work.ts";
import { refsOf, roleRef, routeForRole } from "../../profiles/model-roles.ts";
import { isLocalRole, localRoleMayUse } from "../../sessions/provider-fallback.ts";
import { AccountAffinity, accountForTurn } from "./account-routing.ts";
import { selectPluginTools, type SelectedModelTool } from "../../plugins/tools.ts";
import { resolvePluginCustomization } from "../../profiles/customization.ts";
import type { SelectedMcpTool } from "../../agent/file-turn-core.ts";
import { createOriginalStore } from "../../artifacts/originals.ts";
import { join } from "node:path";
import type { ResolvedProfile } from "../../profiles/resolve.ts";
import {
  RuntimeFileExecutionOwner,
  type CapturedSubmissionConfiguration,
} from "../../sessions/file-execution.ts";
import type { RuntimeCommandApprovalOptions } from "../../sessions/command-execution.ts";
import type { TrustedClientSubmitContext } from "../../sessions/client-submit.ts";
import type { ManagedFileOwnerPort } from "../../tools/managed-files/types.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import { initialSession, appendEvent, sessionIdentity } from "./session-state.ts";
import { assertChildProviderBinding, providerBindingFor, rolesOf } from "./provider-binding.ts";
import { controlValue } from "./rpc-frames.ts";
import { latestSessionIn, recordSessionCwd, restoredSession } from "./session-home.ts";
import type { SessionContext } from "./runtime-state.ts";
import type { RuntimeContext } from "./context.ts";
import {
  admittedWorkspace,
  ownersOfAdmitted,
  runHostScope,
  type FolderOwners,
} from "./folder-owners.ts";
import { personPoster } from "../../sessions/child-steer.ts";

export async function installRuntimeOwner(ctx: RuntimeContext): Promise<void> {
  const selectedEntry = ctx.profileCatalog.loadProfile(ctx.startupProfileId);
  if (selectedEntry?.status !== "available")
    throw new Error("selected private profile is unavailable");
  if (ctx.rememberedProfileId !== ctx.startupProfileId)
    ctx.profileSelection.remember(ctx.startupProfileId);
  // The runtime resumes the session its remembered profile worked in last in the launch folder.
  const startupId =
    (await latestSessionIn(ctx, ctx.launchWorkspace, selectedEntry.definition.id)) ?? randomUUID();
  const startupIdentity = sessionIdentity(ctx.stateDirectory, startupId);
  await ctx.loadSessionRecovery(startupIdentity);
  ctx.seed = await restoredSession(ctx, selectedEntry.definition, startupIdentity);
  await recordSessionCwd(ctx, ctx.seed, false, ctx.launchWorkspace.directory);
  const historyPages = new SessionHistoryPages();
  ctx.historyPages = historyPages;
  ctx.historySelectionGeneration = 0;
  ctx.rememberSession(ctx.seed);
  await ctx.refreshAssistantWindow(ctx.seed);
  ctx.skillSettingsGeneration = 0;
  ctx.fileOwnerFor = (folder) => fileOwnerIn(ctx, folder);
  const runtime = ctx.fileOwnerFor({
    workspace: ctx.launchWorkspace,
    grants: ctx.grantService,
    addedRoots: ctx.addedRoots,
  });
  ctx.runtime = runtime;
  ctx.folderOwners.set(
    ctx.launchWorkspace.identity,
    Promise.resolve({
      workspace: ctx.launchWorkspace,
      legacyProfileId: ctx.legacyProfileId,
      grants: ctx.grantService,
      commands: ctx.commandExecution,
      directories: ctx.workspaceDirectories,
      addedRoots: ctx.addedRoots,
      files: runtime,
      mcp: ctx.mcpConnections,
    }),
  );
  const providerPermits = new ProviderPermits(2);
  ctx.providerPermits = providerPermits;
  ctx.providerRetry = DEFAULT_TRANSIENT_RETRY;
  ctx.providerStall = DEFAULT_STREAM_STALL;
  ctx.requestTuning = undefined;

  ctx.accountAffinity = new AccountAffinity();

  /** The role's provider, else the profile's own; both come from the admitted profile alone. */
  const providerForRole = (
    profile: ResolvedProfile,
    role: ModelRole | undefined,
    serviceTier?: string,
    affinity?: { key?: string; peek?: boolean },
  ) => {
    const policy = ctx.modelFallback.policy;
    if (isLocalRole(policy, role) && role !== undefined) {
      // A local-only role is its own bound local server or nothing: never the profile's model, never a followed role.
      const own = rolesOf(profile)[role];
      const bound =
        own &&
        ctx.providers.find(
          (p) =>
            p.credentialReference === own.credentialReference &&
            p.modelReference === own.modelReference,
        );
      if (!bound || !localRoleMayUse(policy, bound)) return undefined;
    }
    const own = providerBindingFor(profile, ctx.providers);
    const routed = routeForRole(
      own,
      rolesOf(profile),
      ctx.providers,
      role,
      // A pinned effort the role's model no longer takes is left out, not an error for the turn.
      (provider, effort) =>
        dialectReasoning(
          providerFamily(provider),
          provider.modelReasoning?.(provider.selection.model),
        )?.efforts.includes(effort)
          ? withModelControls(provider, { effort })
          : provider,
    );
    const account = accountForTurn(
      policy,
      ctx.providers,
      profile,
      own,
      routed,
      ctx.accountAffinity,
      affinity?.key,
      affinity?.peek,
    );
    return (
      account &&
      withEffortMemory(
        withRequestTuning(
          account,
          ctx.requestTuning,
          (model) => ctx.accounts.supportedWindow(model),
          serviceTier,
        ),
        ctx.stateDirectory,
      )
    );
  };
  ctx.providerForRole = providerForRole;
  const childWorktrees = new ChildWorktrees(
    ctx.workspaceDirectory,
    join(ctx.stateDirectory, "worktrees"),
  );
  ctx.childWorktrees = childWorktrees;
  // Worktrees a crashed predecessor left behind: settled ones are gone, the rest await the user.
  const worktreeLeftovers = new Map<string, ChildWorktreeLeftover>();
  ctx.worktreeLeftovers = worktreeLeftovers;
  // One sweep per open folder and worktree folder: the user's setting may name another once its policy arrives.
  const sweeps = new Map<string, Promise<void>>();
  // Folders by real path, so one opened under another spelling is not swept twice at once.
  const swept = new Set([ctx.launchWorkspace.identity]);
  const sweepOf = (workspace: string) => {
    const key = `${workspace}\0${childWorktrees.directory}\0${childWorktrees.branchPrefix}`;
    let sweep = sweeps.get(key);
    if (sweep === undefined) {
      sweep = (async () => {
        try {
          for (const leftover of await childWorktrees.sweep(workspace))
            worktreeLeftovers.set(leftover.id, leftover);
        } catch (error) {
          ctx.reportFailure("the leftover worktree sweep failed; none are offered", error);
        }
      })();
      sweeps.set(key, sweep);
    }
    return sweep;
  };
  ctx.sweepLeftovers = (folder) => {
    if (folder !== undefined) swept.add(folder);
    return Promise.all([...swept].map(sweepOf));
  };
  ctx.sweepsSettled = () => Promise.all(sweeps.values());
  ctx.childPolicyApplied = false;
  void ctx.sweepLeftovers();
  ctx.childSettings = DEFAULT_CHILD_SETTINGS;
  ctx.helperModels = new Map();
  const childWork = new RuntimeChildWork({
    fallbacks: () => ctx.childFallbacks,
    roleModel: (parent, role) => {
      const bound = roleRef(rolesOf(parent.admission.profile.profile), role);
      return bound && refsOf(bound);
    },
    profileModels: (parent) => {
      const profile = parent.admission.profile.profile;
      const own = providerBindingFor(profile, ctx.providers);
      return [
        ...(own === undefined
          ? []
          : [
              {
                credentialReference: own.credentialReference,
                modelReference: own.modelReference,
              },
            ]),
        ...Object.values(rolesOf(profile)).map(refsOf),
      ];
    },
    parallel: () => ctx.childParallel,
    settings: () => ctx.childSettings,
    approvedModels: (sessionId) => ctx.helperModels.get(sessionId) ?? [],
    roleDirs: (parent) => {
      const folder = admittedWorkspace(ctx, parent.admission.frozenSelection).root;
      return [
        join(folder, ".sypi", "agents"),
        join(folder, ".claude", "agents"),
        ...ctx.childSettings.delegation.roleDirs,
      ];
    },
    deliver: (snapshot) => {
      deliverChildResult(ctx, snapshot);
    },
    post: (sessionId, childRunId, text) => {
      try {
        ctx.runTools.addresses.inbox.post(
          childRunId,
          "the agent that started you",
          text,
          false,
          `parent:${sessionId}`,
        );
        return true;
      } catch {
        return false;
      }
    },
    postFromPerson: personPoster(ctx.runTools.addresses.inbox),
    release: (parentRunId) => {
      if (ctx.childWork.retains(parentRunId) || !ctx.childFamilies.delete(parentRunId)) return;
      // Its hosts and folder may now be unused.
      void ctx.reconcileSessionHosts();
    },
    worktrees: childWorktrees,
    ownerOf: async (parent) =>
      (await ownersOfAdmitted(ctx, parent.admission.frozenSelection)).files,
    folderOf: (parent) => admittedWorkspace(ctx, parent.admission.frozenSelection).root,
    validateRole: (role) => assertChildProviderBinding(role, ctx.providers),
    journal: ctx.journal,
    publish: (snapshot) => {
      const previous = ctx.childSnapshots.get(snapshot.child.execution.runId);
      ctx.childSnapshots.set(snapshot.child.execution.runId, snapshot);
      if (snapshot.lifecycle === "terminal") {
        ctx.childIntents.delete(snapshot.child.identity.sessionId);
        ctx.childProgress.delete(snapshot.child.identity.sessionId);
      } else if (
        snapshot.lifecycle === "running" &&
        !ctx.childProgress.has(snapshot.child.identity.sessionId)
      )
        ctx.childProgress.set(snapshot.child.identity.sessionId, { startedAtMs: Date.now() });
      ctx.publishQueue();
      if (
        snapshot.lifecycle === "terminal" &&
        previous?.lifecycle !== "terminal" &&
        (snapshot.outcome === "completed" ||
          snapshot.outcome === "failed" ||
          snapshot.outcome === "denied")
      ) {
        for (const parent of ctx.pluginOwners.values()) {
          if (parent.execution.runId !== snapshot.parent.execution.runId) continue;
          ctx.pluginEvent(
            parent,
            snapshot.outcome === "completed" ? "child.finished" : "child.failed",
            snapshot.outcome === "completed" ? "completed" : "failed",
            snapshot.child.execution.runId,
            snapshot.version,
          );
          break;
        }
      }
    },
    execute: async (admitted, role, signal, serviceTier) => {
      // Observers hear a helper is about to start; they cannot change or stop it.
      for (const parent of ctx.pluginOwners.values()) {
        if (
          parent.execution.runId !==
          admitted.admission.receipt.queue?.enqueue.child?.snapshot.parent.execution.runId
        )
          continue;
        ctx.pluginEvent(parent, "child.starting", "pending", admitted.execution.runId);
        break;
      }
      const childSession = initialSession(
        ctx.stateDirectory,
        {
          id: admitted.execution.profileId,
          displayName: role.label,
          revision: admitted.execution.configRevision,
          sections: {},
        },
        false,
        admitted.admission.scope.identity,
      );
      appendEvent(childSession, {
        kind: "submission.accepted",
        clientId: admitted.admission.scope.clientId,
        submissionId: admitted.admission.scope.submissionId,
        disposition: "queued",
        execution: admitted.execution,
      });
      const parentRunId =
        admitted.admission.receipt.queue?.enqueue.child?.snapshot.parent.execution.runId;
      // The parent's turn may be over: a detached or revived child still answers to its connection.
      const family = parentRunId === undefined ? undefined : childFamilies.get(parentRunId);
      if (!family) throw new Error("admitted child configuration is unavailable");
      const narrowed = family.tools.filter((tool) =>
        role.tools.some((target) =>
          "plugin" in tool
            ? target.kind === "extension" &&
              target.reference.registrationId === tool.plugin.registrationId &&
              target.reference.expectedRevision === tool.plugin.registrationRevision
            : target.kind === "mcp" &&
              target.selectionId === tool.alias &&
              target.toolId === tool.entry.descriptor["name"],
        ),
      );
      const route = ctx.options.pluginRoute;
      const releaseChildTools = route?.dispatcher.retainCustomizationRun(
        admitted.execution.runId,
        runHostScope(ctx, admitted),
        [
          ...narrowed.flatMap((tool) =>
            "plugin" in tool
              ? [
                  {
                    registrationId: tool.plugin.registrationId,
                    revision: tool.plugin.registrationRevision,
                  },
                ]
              : [],
          ),
          // The child's captured request/tool transforms run as they would for its parent.
          ...(admitted.customization?.bindings ?? []).flatMap((binding) => {
            const reference = {
              registrationId: binding.registrationId,
              revision: binding.revision,
            };
            if (!route || parentRunId === undefined) return [];
            const descriptor = route.dispatcher.customizationDescriptor(parentRunId, {
              registrationId: binding.registrationId,
              expectedRevision: binding.revision,
            });
            // Layout selections are presentation only and are not retained for execution.
            const layout = admitted.customization?.layout.some((slot) =>
              slot.contents.some(
                (selector) =>
                  selector.origin === binding.key.origin &&
                  selector.packageId === binding.key.packageId &&
                  selector.contributionId === binding.key.contributionId,
              ),
            );
            if (!descriptor && !layout)
              throw new Error("captured child customization is unavailable");
            return descriptor?.kind === "transforming-hook" &&
              descriptor.phase !== "tool.after_result"
              ? [reference]
              : [];
          }),
        ],
        undefined,
        parentRunId,
      );
      if (route) bindRequestTransforms(admitted, route.dispatcher);
      try {
        const childTools: SelectedModelTool[] = [
          ...narrowed
            .filter((tool): tool is SelectedMcpTool => !("plugin" in tool))
            .map((tool) => ({ ...tool, execution: admitted.execution })),
          ...(route
            ? selectPluginTools({
                dispatcher: route.dispatcher,
                selectors: narrowed.flatMap((tool) => ("plugin" in tool ? [tool.plugin.key] : [])),
                bindings: narrowed.flatMap((tool) =>
                  "plugin" in tool
                    ? [
                        {
                          registrationId: tool.plugin.registrationId,
                          revision: tool.plugin.registrationRevision,
                        },
                      ]
                    : [],
                ),
                originals: createOriginalStore({
                  directory: join(ctx.stateDirectory, "originals"),
                  scope: admitted.admission.scope,
                  journal: ctx.journal,
                }),
                scope: {
                  ...admitted.admission.scope.identity,
                  ...admitted.execution,
                  operationId: admitted.admission.scope.submissionId,
                },
                owner: {
                  identity: admitted.admission.scope.identity,
                  ...runHostScope(ctx, admitted),
                  configRevision: admitted.execution.configRevision,
                  submissionId: admitted.admission.scope.submissionId,
                  clientId: admitted.admission.scope.clientId,
                  admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
                  permissionCeiling: route.permissions(runHostScope(ctx, admitted)),
                },
              })
            : []),
        ];
        await ctx.executeQueued(
          childSession,
          admitted,
          family.connectionId,
          ctx.fanout,
          family.approval,
          childTools,
          signal,
          serviceTier,
        );
      } finally {
        releaseChildTools?.();
      }
      const view = ctx.views
        .loadSessionView(admitted.admission.scope.identity)
        .find((entry) => entry.submissionId === admitted.admission.scope.submissionId);
      return {
        outcome:
          view?.status === "completed"
            ? "completed"
            : view?.status === "stopped"
              ? "interrupted"
              : !view || view.status === "reconciliation-required"
                ? "unknown"
                : "failed",
        text: view?.status === "completed" ? (view.text ?? null) : null,
        retirement: !view || view.status === "reconciliation-required" ? "unknown" : "quiescent",
        // Only the provider's own refusal lets the role's fallback chain move to another model.
        ...(view?.status !== "provider-failed" || view.failure === "no-model-bound"
          ? {}
          : {
              failure:
                view.failure === "provider-rate-limited"
                  ? ("rate-limit" as const)
                  : ("provider-error" as const),
            }),
      };
    },
  });
  ctx.childWork = childWork;
  const childFamilies = new Map<
    string,
    {
      tools: readonly SelectedModelTool[];
      approval: RuntimeCommandApprovalOptions;
      connectionId: string;
      scope: HostScope;
    }
  >();
  ctx.childFamilies = childFamilies;
  const releaseChildOwner = ctx.options.pluginRoute?.dispatcher.children.bind(
    childWork,
    ctx.options.pluginRoute.dispatcher.generations,
  );
  ctx.releaseChildOwner = releaseChildOwner;

  const packageDelegations = new Map<
    string,
    {
      roleId: string;
      roleRevision: string;
      session: SessionContext;
      selection: TrustedClientSubmitContext;
      captured: CapturedSubmissionConfiguration;
      approvalSettings: RuntimeCommandApprovalOptions;
      signal: AbortSignal;
      task: string;
      /** The package's own tool the model-free run invokes instead of starting a child. */
      handoff?: { tool: string; input: PluginHostJson };
      caller: { origin: string; packageId: string; contributionId: string };
      retirement: "quiescent" | "unknown";
      settle(): void;
    }
  >();
  ctx.packageDelegations = packageDelegations;
}

/** A folder's file owner: its tools are rooted in the folder and its approvals asked there. */
function fileOwnerIn(
  ctx: RuntimeContext,
  folder: Pick<FolderOwners, "workspace" | "grants" | "addedRoots">,
): RuntimeFileExecutionOwner {
  return new RuntimeFileExecutionOwner({
    workspaceRoot: folder.workspace.directory,
    originalsDirectory: join(ctx.stateDirectory, "originals"),
    policy: ctx.filePolicy,
    profiles: ctx.profileCatalog,
    journal: ctx.journal,
    skillSettings: ctx.skillSettingsStore,
    workspaceIdentity: folder.workspace.identity,
    grants: folder.grants.enforcement,
    addedRoots: folder.addedRoots,
    mcpInstructions: (profileId) => {
      // Read when the run starts, so the folder's connections exist by then.
      const connections = ctx.folderMcp.get(folder.workspace.identity);
      return ctx.mcpClient.injectInstructions && connections
        ? [connections.instructions(profileId), connections.instructionsNotice(profileId)]
            .filter((part) => part !== "")
            .join("\n\n")
        : "";
    },
    commandPolicyConfigured: ctx.options.commandPolicy !== undefined,
    generations: () => ctx.options.pluginRoute?.dispatcher.generations,
    captureCustomization: (snapshot) => {
      // Roles are frozen here but bound when a child starts (validateRole): one role whose model
      // is gone refuses that child, not every message the session sends.
      resolveChildWork(snapshot.profile.sections.pluginConfiguration.values["hostChildWork"]);
      const resolved = resolvePluginCustomization(
        snapshot.profile,
        ctx.options.pluginRoute?.dispatcher.discover({
          profileId: snapshot.profile.profileId,
          workspaceIdentity: folder.workspace.identity,
        }) ?? [],
      );
      if (resolved.provider && !providerBindingFor(snapshot.profile, ctx.providers))
        throw new TypeError("selected provider binding is unavailable; request was not admitted");
      return resolved;
    },
    checkResumeBindings: async (snapshot) =>
      providerBindingFor(snapshot.profile, ctx.providers) !== undefined,
    ...(ctx.cliSkillSelection === undefined ? {} : { selectedSkillIds: ctx.cliSkillSelection }),
    owner: {
      requestRead: async (request, signal) => {
        const approval = await ctx.requestApproval(
          request,
          "read",
          folder.workspace.directory,
          signal,
        );
        return approval ? { approvalId: approval.approvalId } : undefined;
      },
      requestEdit: async (request) => {
        const approval = await ctx.requestApproval(request, "edit", folder.workspace.directory);
        return approval
          ? {
              approvalId: approval.approvalId,
              ...(approval.selected === undefined ? {} : { selected: approval.selected }),
            }
          : undefined;
      },
      requestWrite: (request) =>
        ctx.requestApproval(request, request.operation, folder.workspace.directory),
      isRevoked: (grantId) => ctx.revokedFileGrantIds.has(grantId),
      isRevokedNow: (...grantIds) =>
        grantIds.some((grantId) => ctx.revokedFileGrantIds.has(grantId)),
    } satisfies ManagedFileOwnerPort,
  });
}

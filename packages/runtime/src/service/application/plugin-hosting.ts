import type { PluginManifest } from "../../../../protocol/src/schemas/plugin-manifest.ts";
import { withDefaultChildRoles } from "../../profiles/default-child-roles.ts";
import { withPackageTools } from "../../profiles/plugin-tool-selection.ts";
import { RuntimeProvisioner } from "../../provisioning/provision.ts";
import { NetworkSecrets } from "../../plugins/backends/network-secrets.ts";
import { PluginSecrets } from "../../plugins/backends/plugin-secrets.ts";
import { profilePluginPackages } from "../../profiles/plugin-packages.ts";
import { PluginRefusal } from "../../plugins/refusal.ts";
import { isDeepStrictEqual } from "node:util";
import { todoSessionKey } from "../../tools/todo.ts";
import { askDialog } from "../../tools/dialog.ts";
import { createPluginRuntime } from "../../plugins/runtime.ts";
import type { PluginRuntimeProfile } from "../../plugins/runtime-context.ts";
import type { PluginHostServices, PluginSessionIdentity } from "../../plugins/host-services.ts";
import type { ChannelDelivery, ChannelRecord } from "../../plugins/channels.ts";
import { PrivateNetworkDestinations } from "../../plugins/backends/destinations.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import type { ProfileDraftCatalog } from "../../profiles/drafts.ts";
import type { ProfileAdmissionSnapshot } from "../../profiles/drafts/types.ts";
import type { ResolvedProfile } from "../../profiles/resolve.ts";
import { buildStamp } from "../runtime-workspace.ts";
import { resolveEffectiveSkillSettings } from "../../skills/settings.ts";
import { issueClientSelectionToken } from "../../sessions/client-submit.ts";
import { composeInstructions } from "../../context/request-context.ts";
import { reflectsSelectedCredential } from "../../providers/_shared/safe-progress.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import { AttachmentContributions, retainContribution } from "../plugin-contributions.ts";
import {
  PrivatePluginManagement,
  type CapturePluginRequestImpact,
  type PluginRequestImpactCapture,
} from "../plugin-management.ts";
import { comparePluginRequests } from "../../plugins/request-impact.ts";
import { controlValue, notify, digest } from "./rpc-frames.ts";
import { appendEvent, sessionIdentity } from "./session-state.ts";
import { CLIENT_ID } from "./runtime-state.ts";
import { providerBindingFor } from "./provider-binding.ts";
import type { PrivateRuntimeProvider } from "./types.ts";
import type { RuntimeContext } from "./context.ts";
import { folderShowing, ownersOf, shownSessionOf } from "./folder-owners.ts";
import { hostedIn, hostFolders } from "./folder-hosts.ts";
import { folderPermissionPrompt } from "./folder-permission-prompt.ts";
import { backgroundModelPorts } from "./background-model.ts";
import { sessionReadPorts } from "./plugin-session-reads.ts";

function unavailableInstallImpact(
  reason: string,
  isCurrent: () => Promise<boolean>,
): PluginRequestImpactCapture {
  return {
    value: { status: "unobservable", scope: "first-turn-normal-core-envelope", reason },
    isCurrent,
  };
}

function installProviderIdentity(binding: PrivateRuntimeProvider | undefined) {
  if (!binding) return null;
  const { fetcher: _fetcher, subscriptionUsage: _usage, selection, ...metadata } = binding;
  const { apiKey: _secret, ...selected } = selection;
  return { ...metadata, selection: selected };
}
function installProfileIdentity(value: ReturnType<ProfileDraftCatalog["admit"]>) {
  return value.status === "admitted"
    ? { profile: value.snapshot.profile, revisions: value.snapshot.revisions }
    : value;
}

/** The catalogue scope of one session's own history. */
const catalogScope = (identity: PluginSessionIdentity) => ({
  runtimeId: identity.runtimeId,
  historyId: identity.historyId,
  clientId: null,
});

export function installPluginHosting(ctx: RuntimeContext): void {
  ctx.setProfilePackage = setProfilePackage;
  ctx.installedForProfile = installedForProfile;

  const durableJournal = { ...ctx.journal, conversation: { ...ctx.journal.conversation } };
  ctx.durableJournal = durableJournal;
  ctx.pluginLifecycleActive = false;
  ctx.offline = false;
  const networkDestinations = new PrivateNetworkDestinations(
    ctx.stateDirectory,
    ctx.workspaceDirectory,
  );
  ctx.networkDestinations = networkDestinations;
  /** The reviewed manifest of an installed package. */
  function installedManifest(origin: string, packageId: string): PluginManifest | undefined {
    return ctx.options.pluginManagement
      ?.list()
      .packages.find(
        ({ binding }) =>
          binding.manifest.identity.origin === origin && binding.manifest.identity.id === packageId,
      )?.binding.manifest;
  }
  function setProfilePackage(
    profileId: string,
    origin: string,
    packageId: string,
    enabled: boolean | null,
    captureRestore?: (restore: () => void) => void,
    manifest: PluginManifest | undefined = installedManifest(origin, packageId),
  ): void {
    const editor = `plugin-enablement-${randomUUID()}`;
    const draft = ctx.profileCatalog.openDraft(editor, profileId);
    try {
      const current = profilePluginPackages(ctx.profileCatalog.resolve(editor, profileId));
      const wasEnabled = current.some(
        (item) => item.origin === origin && item.packageId === packageId && item.enabled,
      );
      const packages = current.filter(
        (item) => item.origin !== origin || item.packageId !== packageId,
      );
      if (enabled !== null) packages.push({ origin, packageId, enabled });
      const section = draft.sections.pluginConfiguration;
      const local = { ...section?.local };
      if (enabled === null) Reflect.deleteProperty(local, "hostPackages");
      else local["hostPackages"] = controlValue(packages);
      // Turning a package on offers its tools to the model once (a tool the person later turns
      // off stays off); turning it off withdraws them.
      if (enabled === true ? !wasEnabled : local["hostSelections"] !== undefined)
        local["hostSelections"] = controlValue(
          withPackageTools(
            local["hostSelections"],
            origin,
            packageId,
            enabled === true
              ? (manifest?.tools.map((tool) => tool.contributionId) ?? [])
              : undefined,
          ),
        );
      if (enabled === true && !wasEnabled && manifest) {
        const roles = withDefaultChildRoles(
          local["hostChildWork"],
          manifest,
          draft.sections.authReferences?.local,
          ctx.filePolicy.grants
            .filter((grant) => grant.operations.includes("read"))
            .map(({ id }) => id),
        );
        if (roles !== local["hostChildWork"]) local["hostChildWork"] = controlValue(roles);
      }
      ctx.profileCatalog.updateDraft(editor, profileId, {
        ...draft.sections,
        pluginConfiguration: {
          ...section,
          local,
        },
      });
      // Saving can publish before lock cleanup throws; retain compensation before entering it.
      captureRestore?.(() => {
        ctx.profileCatalog.discardDraft(editor, profileId);
        const restoring = ctx.profileCatalog.openDraft(editor, profileId);
        try {
          const sections = { ...restoring.sections };
          const previous = draft.sections.pluginConfiguration;
          if (previous) sections.pluginConfiguration = previous;
          else Reflect.deleteProperty(sections, "pluginConfiguration");
          ctx.profileCatalog.updateDraft(editor, profileId, sections);
          if (ctx.profileCatalog.saveDraft(editor, profileId).status !== "saved")
            throw new Error("profile enablement restore failed");
          const saved = ctx.profileCatalog.loadProfile(profileId);
          if (
            saved?.status !== "available" ||
            !isDeepStrictEqual(saved.definition.sections.pluginConfiguration, previous)
          )
            throw new Error("profile enablement restoration unconfirmed");
          ctx.profileCatalog.rebaseUnchangedDrafts(profileId);
          ctx.publishSavedChange();
        } finally {
          ctx.profileCatalog.discardDraft(editor, profileId);
        }
      });
      if (ctx.profileCatalog.saveDraft(editor, profileId).status !== "saved")
        throw new PluginRefusal("enablement-raced");
      ctx.profileCatalog.discardDraft(editor, profileId);
      ctx.profileCatalog.rebaseUnchangedDrafts(profileId);
      ctx.publishSavedChange();
    } finally {
      ctx.profileCatalog.discardDraft(editor, profileId);
    }
  }
  /** The installed packages as the profile sees them in the folder (default: the launch folder). */
  function installedForProfile(profileId: string, folderIdentity = ctx.launchWorkspace.identity) {
    const installed = ctx.options.pluginManagement?.list() ?? {
      generation: "initial",
      packages: [],
    };
    const packages = profilePluginPackages(ctx.profileCatalog.resolve("plugin-list", profileId));
    return {
      ...installed,
      packages: installed.packages.map((item) => {
        const identity = item.binding.manifest.identity;
        const enabled =
          item.enabled &&
          packages.some(
            (entry) =>
              entry.origin === identity.origin && entry.packageId === identity.id && entry.enabled,
          );
        // A package granted only in another folder stays off here until the person answers.
        const permission =
          enabled && (item.state === "active" || item.state === "disabled")
            ? ctx.managedPlugins?.folderPermission(
                identity.origin,
                identity.id,
                folderIdentity,
                profileId,
              )
            : undefined;
        const label = `${item.label}. Current profile: ${enabled ? "enabled" : "inactive"}.`;
        if (permission)
          return {
            ...item,
            enabled,
            state: "needs-permission" as const,
            permission,
            label: `${label} Needs permission in this folder.`,
          };
        return {
          ...item,
          enabled,
          // Only a running package reads as disabled for a profile that does not enable it;
          // failed or unfinished cleanup must stay visible.
          state: enabled || item.state !== "active" ? item.state : ("disabled" as const),
          label,
        };
      }),
    };
  }
  const runtimeProvisioner = new RuntimeProvisioner({ root: join(ctx.stateDirectory, "runtimes") });
  const networkSecrets = new NetworkSecrets(ctx.stateDirectory, ctx.workspaceDirectory);
  ctx.networkSecrets = networkSecrets;
  const pluginSecrets = new PluginSecrets(ctx.stateDirectory, ctx.workspaceDirectory);
  ctx.pluginSecrets = pluginSecrets;
  ctx.redactor.watchStored(networkSecrets.source);
  ctx.redactor.watchStored(pluginSecrets.source);
  /** What packages get beyond their own state that belongs to a session: its job table and the clients' editor. */
  function pluginSessionServices(): Pick<
    PluginHostServices,
    "jobs" | "openFile" | "openUrl" | "handoff" | "dialog" | "sessionControl"
  > {
    const sessionOf = (identity: PluginSessionIdentity) =>
      [...ctx.sessions.values()].find(
        (candidate) =>
          candidate.identity.runtimeId === identity.runtimeId &&
          candidate.identity.historyId === identity.historyId &&
          candidate.identity.sessionId === identity.sessionId,
      );
    return {
      sessionControl: {
        compact: ({ identity, instructions }) => {
          if (!sessionOf(identity)) return false;
          ctx.contextControl.stageManual(identity.sessionId, instructions);
          return true;
        },
        title: async (identity) =>
          (await ctx.journal.getSessionMetadata(catalogScope(identity), identity))?.title ?? "",
        rename: async ({ identity, name }) => {
          const current = await ctx.journal.getSessionMetadata(catalogScope(identity), identity);
          if (!current) return false;
          const done = await ctx.journal.updateSessionMetadata(
            catalogScope(identity),
            identity,
            current.revision,
            { title: name.trim() || null, pinned: current.pinned, archived: current.archived },
          );
          return done.status === "updated" || done.status === "unchanged";
        },
      },
      jobs: ({ identity, packageId, title, stop, input }) => {
        const submissionId = randomUUID();
        const snapshot = ctx.runTools.jobs.startExternal({
          sessionKey: todoSessionKey(identity),
          scope: { clientId: `plugin:${packageId}`, submissionId },
          callId: `plugin-${submissionId}`,
          label: ctx.redactor.text("transcript", title),
          // Looked up at each event: the session's context is replaced when it is reopened.
          sink: (event) => {
            const target = sessionOf(identity);
            if (target) appendEvent(target, event, ctx.fanout);
          },
          stop,
          input,
        });
        return (
          snapshot && { report: (update) => void ctx.runTools.jobs.report(snapshot.jobId, update) }
        );
      },
      openFile: ({ identity, path, line }) => {
        if (!sessionOf(identity)) return false;
        return notify(ctx.fanout, "runtime.plugin.workspace.open", {
          sessionId: identity.sessionId,
          path,
          ...(line === undefined ? {} : { line }),
        });
      },
      dialog: ({ identity, origin, spec, signal }) => {
        const target = sessionOf(identity);
        if (!target)
          return Promise.resolve({ outcome: "unavailable", selected: [], text: null } as const);
        return askDialog({
          broker: ctx.runTools.asks,
          sink: (event) => appendEvent(target, event, ctx.fanout),
          identity,
          origin,
          spec,
          signal,
        });
      },
      openUrl: ({ identity, url }) => {
        if (!sessionOf(identity)) return false;
        return notify(ctx.fanout, "runtime.plugin.url.open", {
          sessionId: identity.sessionId,
          url,
        });
      },
      handoff: ({ identity, note }) => {
        if (!sessionOf(identity)) return false;
        return notify(ctx.fanout, "runtime.plugin.session.handoff", {
          sessionId: identity.sessionId,
          note,
        });
      },
    };
  }
  /** The connection id a channel message is submitted under: no screen needs to be attached. */
  const CHANNEL_CONNECTION = "channel-runtime";
  /** Longest a routed message may wait for its turn before the channel is told it could not be completed. */
  const CHANNEL_TURN_LIMIT_MS = 30 * 60_000;
  const channelSubmissions = new Map<string, () => void>();
  ctx.channelSubmissions = channelSubmissions;
  /** What the application does for channel packages: run a routed message, answer an approval once, show what happened. */
  function pluginChannelServices(): NonNullable<PluginHostServices["channels"]> {
    return {
      // A message becomes a turn of the open session, and only when that session is the routed profile's.
      redact: (text: string) => ctx.redactor.text("transcript", text),
      loopbackDevelopment: ctx.options.channelLoopbackDevelopment ?? false,
      deliver: async (input: ChannelDelivery, started) => {
        const current = shownSessionOf(ctx, input.instance.profileId);
        if (!current) return undefined;
        const clientId = CLIENT_ID;
        const submissionId = randomUUID();
        // Each delivery acts for its own session, so it submits under a window of its own.
        const connectionId = `${CHANNEL_CONNECTION}:${submissionId}`;
        ctx.windows.set(connectionId, {
          session: current,
          generation: ++ctx.historySelectionGeneration,
          workspace: folderShowing(ctx, current),
        });
        started(submissionId);
        let settle!: () => void;
        const completed = new Promise<void>((finish) => {
          settle = finish;
        });
        channelSubmissions.set(submissionId, settle);
        const limit = setTimeout(settle, CHANNEL_TURN_LIMIT_MS);
        try {
          const submitted = await ctx.dispatchCore(
            encodeRpcRequest("client.session.submit", submissionId, {
              sequenceId: submissionId,
              selectionRevision: issueClientSelectionToken(
                ctx.trustedSelection(current, connectionId),
              ),
              payload: { text: input.text },
            }),
            "user",
            () => false,
            connectionId,
            true,
          );
          const result = submitted && parseRpcEnvelope(submitted);
          if (!result || result.kind !== "response" || "error" in result) return undefined;
          await completed;
          if (
            ctx.views.readSessionView(current.identity, clientId, submissionId)?.status !==
            "completed"
          )
            return undefined;
          return await ctx.journal.conversation.readLatestAssistantText({
            identity: current.identity,
            clientId,
            submissionId,
            profileId: input.instance.profileId,
          });
        } finally {
          clearTimeout(limit);
          channelSubmissions.delete(submissionId);
          ctx.windows.delete(connectionId);
        }
      },
      // Only once or deny, through the same consent path as the screen; never a saved grant.
      decide: (approvalId, decision) =>
        ctx
          .serializeQueue(async () => {
            const entry = ctx.approvalRecords.get(approvalId);
            const command = ctx.pendingCommandApprovals.has(approvalId);
            if (!entry || entry.receipt || (!command && !ctx.pendingApprovals.has(approvalId)))
              return false;
            const choice = decision === "approve" ? "allow-once" : "deny";
            if (!command) ctx.approvalReviews.admit(approvalId, choice, undefined);
            await ctx.grantRoutes(
              command ? "client.command.approval.decide" : "client.approval.decide",
              {
                [command ? "target" : "approval"]: entry.target,
                decision: choice,
              },
            );
            return true;
          })
          .catch((error: unknown) => {
            // The channel tells a settled approval from a failed decision by the rejection.
            ctx.reportFailure("a remote approval decision failed", error);
            throw error;
          }),
      record: (entry: ChannelRecord, listed: boolean) => {
        notify(ctx.fanout, "runtime.plugin.channel.record", { ...entry });
        if (!listed || !entry.event.startsWith("approval-")) return;
        // The Jobs tray is where the person sees it: one finished line per remote answer.
        const target = ctx.sessionOfProfile(entry.profileId) ?? ctx.seed;
        const submissionId = randomUUID();
        const snapshot = ctx.runTools.jobs.startExternal({
          sessionKey: todoSessionKey(target.identity),
          scope: { clientId: `channel:${entry.channel}`, submissionId },
          callId: `channel-${submissionId}`,
          label: ctx.redactor.text(
            "transcript",
            `${entry.channel}: ${entry.detail}${entry.sender === undefined ? "" : ` (${entry.sender})`}`,
          ),
          sink: (event) => appendEvent(target, event, ctx.fanout),
          stop: undefined,
        });
        if (snapshot)
          void ctx.runTools.jobs.report(snapshot.jobId, {
            status: entry.event === "approval-refused" ? "failed" : "exited",
            exitCode: entry.event === "approval-refused" ? 1 : 0,
          });
      },
    };
  }
  /** Wake sessions waiting for the packages to be ready to serve (see `openWakeSession`). */
  const pluginReadyListeners = new Set<() => void>();
  ctx.pluginReadyListeners = pluginReadyListeners;
  // Admission is pure in catalog revision + skill revision + workspace + profile ids.
  const profilesMemo = new Map<string, { key: string; value: readonly PluginRuntimeProfile[] }>();
  ctx.pluginIdleStopMinutes = 5;
  const managedPlugins =
    ctx.options.pluginManagement || ctx.options.pluginRoute
      ? undefined
      : createPluginRuntime({
          stateDirectory: ctx.stateDirectory,
          workspaceDirectory: ctx.workspaceDirectory,
          managedRuntimes: runtimeProvisioner,
          runtimeId: sessionIdentity(ctx.stateDirectory, "").runtimeId,
          ...(ctx.options.pluginActivationWaitMs === undefined
            ? {}
            : { activationWaitMs: ctx.options.pluginActivationWaitMs }),
          idleStopMinutes: () => ctx.pluginIdleStopMinutes,
          build: buildStamp(process.argv[1] ?? ""),
          holdsHost: (instanceId) => ctx.portable?.holdsInstance(instanceId) ?? false,
          enableProfile: (profileId, origin, packageId, captureRestore, manifest) =>
            setProfilePackage(profileId, origin, packageId, true, captureRestore, manifest),
          services: {
            secrets: pluginSecrets,
            background: backgroundModelPorts(ctx),
            sessions: sessionReadPorts(ctx),
            ...pluginSessionServices(),
            channels: pluginChannelServices(),
          },
          grants: ctx.journal.grants,
          offline: () => ctx.offline,
          credentials: async (reference, _destination, context) => {
            // A secret the user stored for this destination wins; it never leaves the host.
            const stored = networkSecrets.header(reference);
            if (stored) return stored;
            const captured = context.occurrence
              .admittedConfig as unknown as ProfileAdmissionSnapshot;
            const credentialBinding = providerBindingFor(captured.profile, ctx.providers);
            if (!credentialBinding || credentialBinding.credentialReference !== reference)
              throw new Error("credential reference unavailable for this profile");
            return { Authorization: `Bearer ${credentialBinding.selection.apiKey}` };
          },
          consent: {
            get enforcement() {
              return ctx.grantService.enforcement;
            },
            request: (target, context) => ctx.requestPluginConsent(target, context),
          },
          purgeProfiles: () => ctx.profileCatalog.listProfiles().map(({ id }) => id),
          folders: () => hostFolders(ctx),
          hosted: (folderIdentity, profileId) => hostedIn(ctx, folderIdentity, profileId),
          askFolderPermission: folderPermissionPrompt(ctx),
          profiles: (workspaceIdentity = ctx.workspaceIdentity) => {
            const ids = ctx.profileCatalog.listProfiles().map(({ id }) => id);
            const skillRevision = ctx.skillSettingsStore.read().revision;
            const key = JSON.stringify([ctx.profileCatalog.admissionRevision, skillRevision, ids]);
            const memo = profilesMemo.get(workspaceIdentity);
            if (memo?.key === key) return memo.value;
            const value = ids.flatMap((id) => {
              const captured = ctx.profileCatalog.admit("plugin-runtime", id);
              if (captured.status !== "admitted") return [];
              return [
                {
                  profileId: id,
                  packages: profilePluginPackages(captured.snapshot.profile),
                  configRevision: `sha256:${digest(
                    JSON.stringify([
                      id,
                      captured.snapshot.revisions,
                      captured.snapshot.profile.sections,
                      skillRevision,
                      workspaceIdentity,
                    ]),
                  )}`,
                  config: controlValue(captured.snapshot) as PluginHostJson,
                },
              ];
            });
            profilesMemo.set(workspaceIdentity, { key, value });
            return value;
          },
          activate: (active) => {
            if (!managedPlugins) return;
            ctx.options = {
              ...ctx.options,
              pluginRoute: {
                dispatcher: managedPlugins.dispatcher,
                events: managedPlugins.events,
                contributions: managedPlugins.contributions,
                authenticateAttachment: (connectionId, _attachmentId, identity) =>
                  ctx.savedSubscribers.has(connectionId) &&
                  [...ctx.sessions.values()].some(
                    (current) => current.identity.sessionId === identity.sessionId,
                  ),
                permissions: (scope) => managedPlugins.permissions(scope),
                holds: (scope, pkg, capability) => managedPlugins.holds(scope, pkg, capability),
              },
            };
            managedPlugins.dispatcher.bindToolConsent(
              ctx.grantService.enforcement,
              ctx.requestPluginConsent,
            );
            ctx.portable ??= new AttachmentContributions(
              managedPlugins.dispatcher,
              managedPlugins.contributions.presentation,
              managedPlugins.contributions.mode,
              ctx.pluginConfigRevision,
              ctx.pluginLayout,
              (delivery) => retainContribution(ctx.views, delivery),
              (connectionId) => ctx.workspaceOf(connectionId).identity,
            );
            ctx.setPluginLifecycle(active);
            for (const listener of pluginReadyListeners) listener();
            if (active) for (const current of ctx.sessions.values()) ctx.rememberSession(current);
          },
        });
  ctx.managedPlugins = managedPlugins;
  let installBaselineClient: string | undefined;
  const captureInstallRequestImpact: CapturePluginRequestImpact = async (input) => {
    if (input.profileId === undefined)
      return unavailableInstallImpact("profile request snapshot unavailable", async () => true);
    const profileId = input.profileId;
    const user = input.user;
    const baselineClient = (installBaselineClient ??= randomUUID());
    const read = () =>
      ctx.skillSettingsStore.withSnapshot((settings) => {
        const before = ctx.profileCatalog.admit(baselineClient, profileId);
        const after = ctx.profileCatalog.admit(user, profileId);
        const beforeProvider =
          before.status === "admitted"
            ? providerBindingFor(before.snapshot.profile, ctx.providers)
            : undefined;
        const selectedProvider =
          after.status === "admitted"
            ? providerBindingFor(after.snapshot.profile, ctx.providers)
            : undefined;
        return {
          settings,
          before,
          after,
          beforeProvider,
          selectedProvider,
          key: digest(
            JSON.stringify({
              before: installProfileIdentity(before),
              after: installProfileIdentity(after),
              settingsRevision: settings.revision,
              beforeProvider: installProviderIdentity(beforeProvider),
              selectedProvider: installProviderIdentity(selectedProvider),
            }),
          ),
        };
      });
    try {
      // The impact is the asking window's: its folder's Skills, MCP servers and command grants.
      const folder = await ownersOf(ctx, ctx.workspaceOf(user));
      const captured = read();
      const capturedMcp = folder.mcp.references(profileId);
      const capturedMcpKey = JSON.stringify(capturedMcp);
      const capturedKey = captured.key;
      const current = async () => {
        try {
          return (
            folder.workspace.identityIsCurrent() &&
            read().key === capturedKey &&
            JSON.stringify(folder.mcp.references(profileId)) === capturedMcpKey
          );
        } catch {
          return false;
        }
      };
      if (captured.before.status !== "admitted" || captured.after.status !== "admitted")
        return unavailableInstallImpact("resolved profile request snapshot unavailable", current);
      const before = captured.before.snapshot,
        after = captured.after.snapshot;
      const effective = (snapshot: ProfileAdmissionSnapshot) => {
        const revision = snapshot.revisions.find(
          (item) => item.profileId === profileId && item.status === "available",
        );
        if (!revision || revision.status !== "available")
          throw new Error("profile revision unavailable");
        const selected = resolveEffectiveSkillSettings({
          snapshot: captured.settings,
          workspaceIdentity: folder.workspace.identity,
          profileId,
          profileRevision: revision.revision,
          profileSkills: snapshot.profile.sections.skills,
          ...(ctx.cliSkillSelection === undefined ? {} : { cliSelection: ctx.cliSkillSelection }),
        });
        if (selected.disabledSkillIds.length) throw new Error("selected Skills unavailable");
        return selected.enabledSkillIds;
      };
      const beforeIds = effective(before),
        afterIds = effective(after);
      const authority = await ctx.grantService.enforcement.capture(profileId);
      const first = await folder.files.capturePreviewSkills(beforeIds, profileId);
      const second =
        JSON.stringify(beforeIds) === JSON.stringify(afterIds)
          ? first
          : await folder.files.capturePreviewSkills(afterIds, profileId);
      const firstSkillIdentity = digest(JSON.stringify(first.skills));
      const secondSkillIdentity =
        second === first ? firstSkillIdentity : digest(JSON.stringify(second.skills));
      const isCurrent = async () => {
        if (!first.hasCurrentAuthority() || !second.hasCurrentAuthority() || !(await current()))
          return false;
        // Installation evidence describes current files, unlike an admitted run's frozen guidance.
        const latestFirst = first.skills.length
          ? await folder.files.capturePreviewSkills(beforeIds, profileId)
          : first;
        const latestSecond =
          second === first
            ? latestFirst
            : second.skills.length
              ? await folder.files.capturePreviewSkills(afterIds, profileId)
              : second;
        return (
          latestFirst.status === "ready" &&
          latestSecond.status === "ready" &&
          digest(JSON.stringify(latestFirst.skills)) === firstSkillIdentity &&
          (latestSecond === latestFirst ||
            digest(JSON.stringify(latestSecond.skills)) === secondSkillIdentity) &&
          latestFirst.hasCurrentAuthority() &&
          (latestSecond === latestFirst || latestSecond.hasCurrentAuthority()) &&
          (await latestFirst.isCurrent()) &&
          (latestSecond === latestFirst || (await latestSecond.isCurrent())) &&
          ctx.grantService.enforcement.current(profileId, authority) &&
          (await current())
        );
      };
      if (first.status !== "ready" || second.status !== "ready" || !(await isCurrent()))
        return unavailableInstallImpact("selected Skill request snapshot unavailable", current);
      const instructions = (snapshot: ProfileAdmissionSnapshot, skills: typeof first) => {
        const text = snapshot.profile.sections.instructions.values["text"];
        if (typeof text !== "string") throw new Error("profile instructions unavailable");
        const result = composeInstructions(text, skills.skills, skills.skills.length > 0);
        if (
          ctx.providers.some(
            (binding) =>
              binding.selection.apiKey.length > 0 &&
              reflectsSelectedCredential(result, binding.selection.apiKey),
          )
        )
          throw new Error("request instructions unavailable");
        return result;
      };
      const configuration = after.profile.sections.pluginConfiguration;
      const prospective: ResolvedProfile = {
        ...after.profile,
        sections: {
          ...after.profile.sections,
          pluginConfiguration: {
            ...configuration,
            values: {
              ...configuration.values,
              hostPackages: [
                ...profilePluginPackages(after.profile)
                  .filter(
                    (pkg) =>
                      pkg.origin !== input.proposed.origin || pkg.packageId !== input.proposed.id,
                  )
                  .map((pkg) => ({ ...pkg })),
                { origin: input.proposed.origin, packageId: input.proposed.id, enabled: true },
              ],
            },
          },
        },
      };
      return {
        value: comparePluginRequests({
          provider: captured.selectedProvider,
          beforeProvider: captured.beforeProvider,
          before: {
            profile: before.profile,
            instructions: instructions(before, first),
            skillResources: first.skills.length > 0,
            manifests: input.before,
            enabled: input.enabled,
          },
          after: {
            profile: prospective,
            instructions: instructions(after, second),
            skillResources: second.skills.length > 0,
            manifests: input.after,
            enabled: input.enabled,
          },
          allowWrite: ctx.filePolicy.grants.some((grant) => grant.operations.includes("write")),
          allowCommand:
            ctx.options.commandPolicy !== undefined ||
            authority.grants.some(
              (grant) =>
                grant.profileId === profileId &&
                grant.status === "active" &&
                grant.selector.family === "command" &&
                (grant.scope.kind === "all-workspaces" ||
                  grant.scope.workspaceId === folder.workspace.identity),
            ),
          externalTools: ctx.selectMcpTools !== undefined || Object.keys(capturedMcp).length > 0,
        }),
        isCurrent,
      };
    } catch {
      return unavailableInstallImpact("profile request composition unavailable", async () => false);
    }
  };
  if (managedPlugins)
    ctx.options = {
      ...ctx.options,
      pluginManagement: new PrivatePluginManagement({
        stateDirectory: ctx.stateDirectory,
        workspaceDirectory: ctx.workspaceDirectory,
        host: managedPlugins.host,
        captureRequestImpact: captureInstallRequestImpact,
        provisioner: runtimeProvisioner,
      }),
    };
}

import type { PlacementUsage } from "./placement.ts";
import { createResourceSampler, type PackageResources } from "./process-resources.ts";
import {
  type PluginRuntimeInput,
  packageKey,
  channelOf,
  type PluginRuntimeContext,
  type HostEntry,
  type HostFolder,
  hostKey,
  hostKeyFolder,
  hostKeyPackage,
} from "./runtime-context.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { InstallReceiptStore, type GraphRevision } from "./install-receipts.ts";
import { heldAsUnconfirmed } from "./sandbox-placement.ts";
import { addStartupNotice } from "../storage/startup-notices.ts";
import { createAuthority, effectCapabilities } from "./runtime-authority.ts";
import { createFolderPermission } from "./folder-permission.ts";
import { PluginGenerationRegistry } from "./generations.ts";
import { ContributionRegistry } from "./contribution-registry.ts";
import { randomUUID } from "node:crypto";
import { portableContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import { PluginCommandDispatcher, type HostScope } from "./dispatch.ts";
import { PluginPresentationBackend } from "./dispatch-presentation.ts";
import { PluginEventPublisher } from "./hooks.ts";
import type { ProcessPluginHost } from "./process-host.ts";
import type { PluginHostInstance } from "../../../protocol/src/plugin-host-contract.ts";
import { migrationBoundaries } from "./runtime-migration.ts";
import { PrivateNetworkDestinations } from "./backends/destinations.ts";
import { PluginSecretScrubber, PluginJobRegistry } from "./host-services.ts";
import { type ChannelInstance, ChannelHub, openWebSocket } from "./channels.ts";
import { admittedPackageConfiguration } from "../profiles/plugin-packages.ts";
import { PluginRemovalController } from "./removal.ts";
import { createRetirement } from "./runtime-retirement.ts";
import { createHostSupervisor } from "./runtime-hosts.ts";
import { createPluginManagement } from "./runtime-management.ts";
import { activateLocalGraph } from "./activation.ts";
import { pluginStateWriterIdentity } from "./state-migration.ts";
import type { EffectCapability } from "./effects.ts";
import { reapStaleSessions, sessionRegistryDirectory } from "../commands/session-registry.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

const matches =
  (item: { folder: string; profileId: string; digest: string }) =>
  ({ folder, instance }: HostEntry) =>
    item.folder === folder.identity &&
    item.profileId === instance.profileId &&
    item.digest === instance.package.digest;

type RefreshOptions = { readonly retainUnchangedHosts?: boolean; readonly automatic?: boolean };

/** Starts only user-approved staged entries; no optional package imports or ambient environment. */
export function createPluginRuntime(input: PluginRuntimeInput) {
  const store = new InstallReceiptStore(input);
  const launch: HostFolder = {
    identity: realPath(input.workspaceDirectory),
    root: input.workspaceDirectory,
  };
  const folders = (): readonly HostFolder[] => {
    const extra = new Map<string, HostFolder>();
    for (const folder of input.folders?.() ?? []) extra.set(folder.identity, folder);
    extra.delete(launch.identity);
    return [launch, ...extra.values()];
  };
  const hostFolders = (manifest: Pick<PluginManifest, "channels">) =>
    manifest.channels ? [launch] : folders();
  // A channel package's one launch-folder host serves its profile wherever a folder hosts it.
  const hostsProfile = (
    manifest: Pick<PluginManifest, "channels">,
    folderIdentity: string,
    profileId: string,
  ) =>
    manifest.channels
      ? folders().some((folder) => input.hosted?.(folder.identity, profileId) ?? true)
      : (input.hosted?.(folderIdentity, profileId) ?? true);
  const {
    authority,
    granted,
    answered,
    close: closeAuthority,
  } = createAuthority(input.stateDirectory);
  const folderPermission = createFolderPermission({
    authority,
    answered,
    grants: input.grants,
    ask: input.askFolderPermission,
    configRevision: (folderIdentity, profileId) =>
      input.profiles(folderIdentity).find((profile) => profile.profileId === profileId)
        ?.configRevision,
    allowed: () => api.refresh({ retainUnchangedHosts: true }),
  });
  const generations = new PluginGenerationRegistry(input.activationWaitMs);
  const installedReview = (origin: string, id: string) => store.activeReview(origin, id);
  // A channel package's one host runs in the launch folder, so that folder's question holds it back.
  const hostFolderOf = (
    review: { manifest: Pick<PluginManifest, "channels"> },
    folderIdentity: string,
  ) => (review.manifest.channels ? launch.identity : folderIdentity);
  /** What holds an installed package back in the folder: see folderPermission.status. */
  const heldBack = (origin: string, id: string, folderIdentity: string, profileId: string) => {
    // A closed runtime starts nothing and its grant store is shut: its packages read failed.
    if (ctx.state.closed) return undefined;
    const review = installedReview(origin, id);
    return (
      review && folderPermission.status(review, hostFolderOf(review, folderIdentity), profileId)
    );
  };
  let closing: Promise<void> | undefined;
  const registry = new ContributionRegistry(randomUUID(), portableContributionMode);
  const dispatcher = new PluginCommandDispatcher(registry, generations, () =>
    presentation.retire(),
  );
  const events = new PluginEventPublisher();
  const hosts = new Map<string, HostEntry>();
  const sampleResources = createResourceSampler();
  const endedHosts = new WeakSet<ProcessPluginHost>();
  const crashes = new Map<string, number[]>();
  const crashHalts = new Map<string, string>();
  const settingsNotices = new Map<string, string>();
  const crashed = new Set<string>();
  const restarting = new Set<string>();
  const disabled = new Set<string>();
  const quiescing = new Set<string>();
  const updateDrained = new Set<string>();
  const disableFailures = new Map<string, string[]>();
  const approvingProfiles = new Map<
    string,
    { profileId: string; origin: string; packageId: string }
  >();
  const { migrationPath, migrationRefusal } = migrationBoundaries(input.stateDirectory);
  const retirementFailures = new Map<string, { instance: PluginHostInstance; failure: string }>();
  const removing = new Map<string, GraphRevision["packages"][number]>();
  const enabled = (
    instance: PluginHostInstance,
    folderIdentity = (hosts.get(instance.instanceId)?.folder ?? launch).identity,
  ) =>
    !disabled.has(packageKey(instance.package.origin, instance.package.id)) &&
    input
      .profiles(folderIdentity)
      .some(
        (profile) =>
          profile.profileId === instance.profileId &&
          profile.packages.some(
            (item) =>
              item.origin === instance.package.origin &&
              item.packageId === instance.package.id &&
              item.enabled,
          ),
      );
  const admitting = (instance: PluginHostInstance, folderIdentity?: string) =>
    enabled(instance, folderIdentity) && !quiescing.has(instance.instanceId);
  const activate = () =>
    input.activate(
      store
        .currentGraphRevisionForAdmission()
        .packages.some(
          ({ review }) =>
            !disabled.has(packageKey(review.manifest.identity.origin, review.manifest.identity.id)),
        ),
    );
  const presentation = new PluginPresentationBackend(
    registry,
    portableContributionMode,
    (record, occurrence) =>
      !quiescing.has(occurrence.instance.instanceId) &&
      ((admitting(occurrence.instance) && generations.selects(occurrence.instance)) ||
        dispatcher.retainsPresentation(occurrence)) &&
      registry.ownedBy(record.registrationId, occurrence.instance.instanceId) &&
      generations.declares(occurrence.instance, record.descriptor),
  );
  const destinations = new PrivateNetworkDestinations(
    input.stateDirectory,
    input.workspaceDirectory,
  );
  const scrubber = new PluginSecretScrubber();
  const declaredSecret = (origin: string, packageId: string, secretId: string) =>
    generations
      .current()
      .graph.packages.find(
        ({ review }) =>
          review.manifest.identity.origin === origin && review.manifest.identity.id === packageId,
      )
      ?.review.manifest.secretSettings?.find((setting) => setting.id === secretId);
  /** The live instance a channel frame concerns, only while it is enabled and holds the `channel` grant. */
  const channelHost = (channel: ChannelInstance) => {
    const target = hosts.get(channel.instanceId);
    return target &&
      admitting(target.instance, target.folder.identity) &&
      granted(target.instance, "channel", target.folder.identity)
      ? target
      : undefined;
  };
  const channelServices = input.services?.channels;
  const channels = channelServices
    ? new ChannelHub({
        now: Date.now,
        declared: (channel) => {
          if (channelHost(channel) === undefined) return [];
          let selected;
          try {
            selected = generations.current();
          } catch {
            return []; // first start: attach runs while packages register, before a graph is selected
          }
          return (
            selected.graph.packages.find(
              ({ review }) =>
                review.manifest.identity.origin === channel.origin &&
                review.manifest.identity.id === channel.packageId,
            )?.review.manifest.channels ?? []
          );
        },
        settings: (channel) => {
          const profile = input.profiles().find(({ profileId }) => profileId === channel.profileId);
          try {
            return profile
              ? admittedPackageConfiguration(
                  profile.config,
                  channel.profileId,
                  channel.origin,
                  channel.packageId,
                )
              : null;
          } catch {
            return null;
          }
        },
        deliver: channelServices.deliver,
        decide: channelServices.decide,
        record: channelServices.record,
        open: channelServices.open ?? openWebSocket,
        redact: channelServices.redact,
        loopbackDevelopment: channelServices.loopbackDevelopment ?? false,
        notify: (instanceId, notice) => hosts.get(instanceId)?.host.notifyChannel(notice),
        occurrence: (instanceId, ms) => hosts.get(instanceId)?.host.channelOccurrence(ms),
      })
    : undefined;
  /** Asks every running channel package that has senders listed and no link to connect; settings or an approval may have just allowed it. */
  const attachRunning = () => {
    for (const { instance } of hosts.values()) channels?.attach(channelOf(instance));
  };
  const jobs = input.services?.jobs
    ? new PluginJobRegistry(
        input.services.jobs,
        (instanceId, jobId) => hosts.get(instanceId)?.host.notifyJobStop(jobId),
        (instanceId, jobId, text) => hosts.get(instanceId)?.host.notifyJobInput(jobId, text),
      )
    : undefined;
  const removal = new PluginRemovalController(store, generations);
  const retainedWriterPackages = new Map<string, Set<string>>();
  const retirements = new Map<string, Promise<void>>();
  const updatePreparations = new Map<string, Promise<void>>();
  const ctx: PluginRuntimeContext = {
    input,
    store,
    launch,
    folders,
    hostFolders,
    hostsProfile,
    generations,
    registry,
    dispatcher,
    events,
    hosts,
    endedHosts,
    crashes,
    crashHalts,
    settingsNotices,
    crashed,
    restarting,
    disabled,
    quiescing,
    updateDrained,
    disableFailures,
    approvingProfiles,
    retirementFailures,
    removing,
    retainedWriterPackages,
    retirements,
    updatePreparations,
    presentation,
    destinations,
    scrubber,
    channels,
    jobs,
    removal,
    state: {
      activating: 0,
      recovering: undefined,
      closed: false,
      ledger: undefined,
      effects: undefined,
      migrationCleanupFailure: undefined,
    },
    authority,
    granted,
    awaitsFolderPermission: (review, folderIdentity, profileId) =>
      folderPermission.awaits(review, folderIdentity, profileId),
    heldForFolderPermission: (origin, id, folderIdentity, profileId) =>
      !!heldBack(origin, id, folderIdentity, profileId),
    enabled,
    admitting,
    activate,
    declaredSecret,
    channelHost,
    attachRunning,
    migrationPath,
    migrationRefusal,
  };
  const retirement = createRetirement(ctx);
  const { settleDrainedRetirements } = retirement;
  const supervisor = createHostSupervisor(ctx, retirement, (options) => api.refresh(options));
  const { ready, replacesWriters } = supervisor;
  const host = createPluginManagement(ctx, supervisor, retirement);
  /** False when a migration began before the hold: the caller activates the graph instead. */
  const join = async (graph: GraphRevision, automatic: boolean) => {
    const release = await generations.waitActivation();
    try {
      if (!generations.joinable(graph)) return false;
      const resources = store.beginActivation(graph.packages.map(({ review }) => review));
      const hosted = new Set(hosts.keys());
      // Parked and dormant hosts are entries too and keep their bindings; a halted one may drop out.
      const running = new Set(
        [...hosts].filter(([, entry]) => !endedHosts.has(entry.host)).map(([id]) => id),
      );
      let joined = false;
      // Status reads a pass in flight as active, whichever way the graph is being reached.
      ctx.state.activating++;
      try {
        // A failed start discards the hosts this pass created and the prepared bindings itself.
        await ready(graph, resources, true, "join", automatic);
        try {
          generations.join(graph, running);
        } catch (error) {
          const created = [...hosts.keys()].filter((id) => !hosted.has(id));
          await retirement.discard(graph, new Set(created));
          throw error;
        }
        joined = true;
        registry.publish(graph.revision);
        activate();
        attachRunning();
        return true;
      } finally {
        ctx.state.activating--;
        await resources.release(joined);
      }
    } finally {
      release();
    }
  };
  /** One planned refresh; "replan" when the turn came after something changed what it planned on. */
  const refreshPass = async ({
    retainUnchangedHosts = false,
    automatic = false,
  }: RefreshOptions): Promise<"replan" | undefined> => {
    const graph = store.currentGraphRevisionForAdmission();
    if (!graph.packages.length) return;
    const selected = [...hosts.values()].filter(({ instance }) => generations.selects(instance));
    const planned = generations.selectedSnapshot();
    const expected = graph.packages.flatMap(({ review }) =>
      review.manifest.entry.kind !== "process" ||
      disabled.has(packageKey(review.manifest.identity.origin, review.manifest.identity.id))
        ? []
        : hostFolders(review.manifest).flatMap((folder) =>
            input.profiles(folder.identity).flatMap((profile) =>
              !(
                automatic &&
                !restarting.has(
                  packageKey(review.manifest.identity.origin, review.manifest.identity.id),
                ) &&
                crashHalts.has(
                  hostKey(
                    folder.identity,
                    review.manifest.identity.origin,
                    review.manifest.identity.id,
                    profile.profileId,
                  ),
                )
              ) &&
              hostsProfile(review.manifest, folder.identity, profile.profileId) &&
              !migrationRefusal(
                review.manifest.identity.origin,
                review.manifest.identity.id,
                review.manifest.state.schema,
                profile.profileId,
              ) &&
              profile.packages.some(
                (item) =>
                  item.origin === review.manifest.identity.origin &&
                  item.packageId === review.manifest.identity.id &&
                  item.enabled,
              ) &&
              !folderPermission.awaits(review, folder.identity, profile.profileId)
                ? [
                    {
                      folder: folder.identity,
                      profileId: profile.profileId,
                      digest: review.sha256,
                    },
                  ]
                : [],
            ),
          ),
    );
    const kept = selected.every(
      (entry) => !endedHosts.has(entry.host) && expected.some((item) => matches(item)(entry)),
    );
    const bindingsUnchanged = selected.length === expected.length && kept;
    // Explicit refresh still replaces concurrent writers when no bindings changed.
    if (retainUnchangedHosts && bindingsUnchanged) {
      activate();
      // Saved settings may have just listed the senders of a package that is already running.
      attachRunning();
      return;
    }
    // New bindings with no live host (a folder that just opened, or a profile newly shown or
    // enabled) join the selected graph, so a single writer already running keeps its host and
    // lease instead of being quiesced for a migration it cannot win. Dropping a binding still
    // selects a new graph.
    if (
      retainUnchangedHosts &&
      kept &&
      expected.every(
        (item) => selected.some(matches(item)) || ![...hosts.values()].some(matches(item)),
      ) &&
      (await join(graph, automatic))
    )
      return;
    const packages = graph.packages.map(({ review, directory }) => ({
      review,
      directory,
      approvalReceipt: store.approve(review, "private-user"),
    }));
    const retainAll = retainUnchangedHosts || !bindingsUnchanged;
    await retirement.retireIdleWriters(graph);
    const held = await generations.waitActivation();
    // Whatever held the turn (a commit, a join, a selection) invalidates this plan.
    if (
      store.currentGraphRevisionForAdmission().revision !== graph.revision ||
      generations.selectedSnapshot() !== planned
    ) {
      held();
      return "replan";
    }
    ctx.state.activating++;
    try {
      const result = await activateLocalGraph(store, {
        ...host.activation,
        held,
        ready: (candidate, resources) =>
          ready(candidate, resources, retainAll, "select", automatic),
        generations: {
          registry: generations,
          bindings: (candidate) => generations.preparedBindings(candidate.revision),
          stateIdentity: (identity) => pluginStateWriterIdentity(input.stateDirectory, identity),
          replacesWriters: (candidate, identity) => replacesWriters(candidate, identity, retainAll),
        },
        packages,
        requested: packages.map(({ review }) => review.manifest.identity),
      });
      store.acknowledge(result.transactionId);
    } finally {
      ctx.state.activating--;
    }
    await settleDrainedRetirements();
    return undefined;
  };
  const api = {
    dispatcher,
    events,
    channels,
    generations,
    host,
    destinations,
    contributions: { presentation, mode: portableContributionMode },
    async refresh(options: RefreshOptions = {}) {
      // Anything but the automatic restart (which keeps its halts) is a fresh start.
      if (!options.automatic) crashHalts.clear();
      // Each pass waits its turn, so planning again after another holder moved the graph never spins.
      let pass = await refreshPass(options);
      while (pass === "replan") pass = await refreshPass(options);
    },
    /** The live hosts a folder runs; a channel package's host belongs to the launch folder. */
    hostsOf(workspaceIdentity: string): readonly HostEntry[] {
      return [...hosts.values()].filter(({ folder }) => folder.identity === workspaceIdentity);
    },
    /**
     * Stops a folder's hosts and forgets its crash state. A host something keeps in use (a hold, a
     * retained loop, an open panel) stays up, exactly as when idle.
     */
    async releaseFolder(workspaceIdentity: string): Promise<void> {
      const targets = api
        .hostsOf(workspaceIdentity)
        .filter(
          ({ host: candidate, instance }) =>
            candidate.holds().length === 0 &&
            !dispatcher.retainsLoop(instance.instanceId) &&
            !(input.holdsHost?.(instance.instanceId) ?? false),
        );
      for (const { instance } of targets) events.withdrawConnection(instance.instanceId);
      await Promise.all(
        targets.map(async ({ host: stopping, instance }) => {
          await dispatcher.settleLoops(instance.instanceId, false);
          await events.settleConnection(instance.instanceId);
          await stopping.shutdown("drained");
          hosts.delete(instance.instanceId);
          dispatcher.unbind(instance.instanceId);
          removal.unbind(instance.instanceId);
        }),
      );
      for (const map of [crashHalts, crashes])
        for (const key of map.keys()) if (hostKeyFolder(key) === workspaceIdentity) map.delete(key);
      for (const key of crashed) if (hostKeyFolder(key) === workspaceIdentity) crashed.delete(key);
    },
    /** Retries one halted or failed package; its reason stays until the restart succeeds. */
    async restart(origin: string, id: string) {
      const key = packageKey(origin, id);
      restarting.add(key);
      try {
        await api.refresh({ retainUnchangedHosts: true, automatic: true });
        for (const map of [crashHalts, crashes])
          for (const hostId of map.keys()) if (hostKeyPackage(hostId) === key) map.delete(hostId);
      } finally {
        restarting.delete(key);
      }
    },
    /**
     * Whether a package granted only in another folder is held back in this one: the folder it
     * has permission in and whether the person refused, or undefined.
     */
    folderPermission: heldBack,
    /** Answers that question for every folder; false when nothing held the package back. */
    async answerFolderPermission(
      origin: string,
      id: string,
      folderIdentity: string,
      profileId: string,
      choice: "allow" | "deny",
    ) {
      const review = installedReview(origin, id);
      return (
        !!review &&
        folderPermission.answer(review, hostFolderOf(review, folderIdentity), profileId, choice)
      );
    },
    /** Memory and recent CPU of every running package, sampled now; a stopped one is absent. */
    async resources(): Promise<readonly PackageResources[]> {
      const readings = await Promise.all(
        [...hosts.values()].map(async ({ host: running, instance }) =>
          endedHosts.has(running)
            ? undefined
            : {
                key: packageKey(instance.package.origin, instance.package.id),
                usage: await running.usage(),
                holds: running.holds(),
              },
        ),
      );
      const groups = new Map<string, PlacementUsage[]>();
      const holds = new Map<string, string[]>();
      for (const reading of readings) {
        if (!reading?.usage) continue;
        groups.set(reading.key, [...(groups.get(reading.key) ?? []), reading.usage]);
        if (reading.holds.length > 0)
          holds.set(reading.key, [...(holds.get(reading.key) ?? []), ...reading.holds]);
      }
      const sampled = await sampleResources(groups);
      return [...groups.keys()].flatMap((key) => {
        const found = sampled.get(key);
        const [origin, packageId] = JSON.parse(key) as [string, string];
        const held = holds.get(key);
        return found ? [{ origin, packageId, ...found, ...(held ? { holds: held } : {}) }] : [];
      });
    },
    declaredSecret,
    permissions(scope: HostScope): readonly EffectCapability[] {
      const { profileId } = scope;
      const folderIdentity = scope.workspaceIdentity ?? launch.identity;
      const graph = generations.current().graph;
      return effectCapabilities.filter((capability) =>
        graph.packages.some(
          ({ review }) =>
            !disabled.has(
              packageKey(review.manifest.identity.origin, review.manifest.identity.id),
            ) &&
            (review.manifest.permissionMode === "inherit-profile" ||
              review.manifest.requestedCapabilities.includes(capability)) &&
            [...hosts.values()].some(
              ({ instance, folder }) =>
                (review.manifest.channels !== undefined || folder.identity === folderIdentity) &&
                instance.profileId === profileId &&
                instance.package.digest === review.sha256 &&
                (review.manifest.permissionMode === "inherit-profile" ||
                  granted(instance, capability, folder.identity)) &&
                (input
                  .profiles(folderIdentity)
                  .find((profile) => profile.profileId === profileId)
                  ?.permissions?.includes(capability) ??
                  true),
            ),
        ),
      );
    },
    /** Whether this running package was granted `capability` in this profile, by its own manifest and the person's consent. */
    holds(
      scope: HostScope,
      pkg: { readonly origin: string; readonly id: string },
      capability: EffectCapability,
    ): boolean {
      const { profileId } = scope;
      const folderIdentity = scope.workspaceIdentity ?? launch.identity;
      if (disabled.has(packageKey(pkg.origin, pkg.id))) return false;
      const profile = input.profiles(folderIdentity).find((item) => item.profileId === profileId);
      if (profile?.permissions?.includes(capability) === false) return false;
      return generations
        .current()
        .graph.packages.some(
          ({ review }) =>
            review.manifest.identity.origin === pkg.origin &&
            review.manifest.identity.id === pkg.id &&
            review.manifest.requestedCapabilities.includes(capability) &&
            [...hosts.values()].some(
              ({ instance, folder }) =>
                (review.manifest.channels !== undefined || folder.identity === folderIdentity) &&
                instance.profileId === profileId &&
                instance.package.digest === review.sha256 &&
                granted(instance, capability, folder.identity),
            ),
        );
    },
    async initialize(disabledPackages: readonly { origin: string; id: string }[]) {
      // Hosts a previous runtime of this state left behind have no one to answer to.
      await reapStaleSessions(sessionRegistryDirectory(input.stateDirectory));
      for (const item of disabledPackages) disabled.add(packageKey(item.origin, item.id));
      const graph = store.currentGraphRevisionForAdmission();
      if (!graph.packages.length) {
        generations.commit(graph, [], () => graph);
        activate();
        return;
      }
      const unconfirmed = graph.packages.flatMap(({ review: { manifest, sha256 } }) =>
        !disabled.has(packageKey(manifest.identity.origin, manifest.identity.id)) &&
        heldAsUnconfirmed({ ...manifest.identity, digest: sha256 }, store)
          ? [manifest.displayName ?? manifest.identity.id]
          : [],
      );
      if (unconfirmed.length > 0)
        addStartupNotice(
          input.stateDirectory,
          `SyPi cannot confirm that these plugins are its official ones, so they run in the plugin sandbox and may miss files or network they need: ${unconfirmed.join(", ")}. Open /plugins and choose Update on each to install the official package.`,
        );
      const release = generations.holdActivation();
      try {
        const resources = store.beginActivation(graph.packages.map(({ review }) => review));
        let committed = false;
        try {
          await ready(graph, resources);
          resources.signal.throwIfAborted();
          generations.commit(graph, generations.preparedBindings(graph.revision), () => graph);
          committed = true;
          registry.publish(graph.revision);
          activate();
          // Packages that were installed before this start ask for their channel links now.
          attachRunning();
        } finally {
          await resources.release(committed);
        }
      } finally {
        release();
      }
    },
    close() {
      closing ??= (async () => {
        ctx.state.closed = true;
        try {
          // An activation in flight may be running a migration child; it finishes before hosts go.
          await generations.close();
          await Promise.all([...hosts.values()].map((target) => target.host.shutdown("drained")));
          await Promise.all(retirements.values());
        } finally {
          // Uncertain host cleanup must not leave the journal open: Windows then cannot remove it.
          closeAuthority();
        }
      })();
      return closing;
    },
  };
  return api;
}

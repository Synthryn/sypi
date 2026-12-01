import { installedRuntimeVersions, managedRuntimeEnvironment } from "../provisioning/catalog.ts";
import type { RuntimeProvisioner } from "../provisioning/provision.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { hostValueEnvironment } from "./host-values.ts";
import { resolve, relative, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  applyGrantCommand,
  matchesGrant,
  type AuthoritySnapshot,
  type GrantStore,
  type GrantSelector,
  type ConsentOffer,
  type ConsentReceipt,
} from "../permissions/grants.ts";
import { portableContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import type {
  PluginHostInstance,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { ContributionRegistry } from "./contribution-registry.ts";
import { PluginGenerationRegistry, type GenerationBinding } from "./generations.ts";
import {
  PluginCommandDispatcher,
  PluginPresentationBackend,
  createPluginEffectLedger,
  pluginConsentPreparation,
  type PluginConsentTarget,
} from "./dispatch.ts";
import { PluginEventPublisher } from "./hooks.ts";
import { ChannelHub, openWebSocket, type ChannelInstance } from "./channels.ts";
import { admittedPackageConfiguration } from "../profiles/plugin-packages.ts";
import { describeWrite } from "./backends/workspace-files.ts";
import {
  PluginJobRegistry,
  PluginSecretScrubber,
  type PluginHostServices,
} from "./host-services.ts";
import type { PluginHostReservationModel } from "./host-state.ts";
import type { ProcessPluginHost } from "./process-host.ts";
import { PrivateNetworkDestinations } from "./backends/destinations.ts";
import type { NetworkCredentialResolver } from "./backends/network.ts";
import {
  consentEffect,
  EffectRefusal,
  PrivateEffectState,
  type EffectAuthority,
  type PluginEffectLedger,
  type EffectBackendContext,
  type EffectCapability,
  type EffectOccurrenceInput,
} from "./effects.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import {
  InstallReceiptStore,
  type GraphRevision,
  type ActivationResources,
} from "./install-receipts.ts";
import { PluginRemovalController } from "./removal.ts";
import {
  PluginApprovalRestorationError,
  type PluginManagementHost,
} from "../service/plugin-management.ts";
import { reapStaleSessions, sessionRegistryDirectory } from "../commands/session-registry.ts";
import { activateLocalGraph } from "./activation.ts";
import {
  pluginStateWriterIdentity,
  runDeclaredStateMigration,
  StateMigrationCleanupError,
  readPluginMigrationBoundary,
  MIGRATED_DATA_WARNING,
  MigratedPluginDataError,
} from "./state-migration.ts";
import { writePrivateJsonAtomic } from "../storage/private-files.ts";

interface PluginRuntimeProfile {
  readonly profileId: string;
  readonly configRevision: string;
  readonly config: PluginHostJson;
  readonly permissions?: readonly EffectCapability[];
  readonly packages: readonly {
    readonly origin: string;
    readonly packageId: string;
    readonly enabled: boolean;
  }[];
}
const effectCapabilities: readonly EffectCapability[] = [
  "state.read",
  "state.write",
  "presentation.publish",
  "desktop.submit",
  "network.request",
  "job.register",
  "workspace.open",
  "url.open",
  "workspace.write",
  "secret.read",
  "channel",
  "model.submit",
  "tool.catalog",
  "tool.nested",
  "original.read",
  "child.roles",
  "child.status",
  "child.await",
  "child.delegate",
  "child.start",
  "child.cancel",
  "child.worktree",
  "child.handoff",
  "run.continue",
];
const packageKey = (origin: string, id: string) => JSON.stringify([origin, id]);
const channelOf = (instance: PluginHostInstance): ChannelInstance => ({
  instanceId: instance.instanceId,
  digest: instance.package.digest,
  profileId: instance.profileId,
  origin: instance.package.origin,
  packageId: instance.package.id,
});

const selector = (
  origin: string,
  packageId: string,
  digest: string,
  capability: string,
): Extract<GrantSelector, { family: "plugin" }> => ({
  family: "plugin",
  origin,
  packageId,
  digest,
  capability,
  namespace: packageId,
  targetId: "install",
  destinationId: "install",
  revision: digest,
});
// Every persistent grant adds one epoch; only revocations advance the remainder.
const revocationEpoch = (snapshot: AuthoritySnapshot) => snapshot.epoch - snapshot.grants.length;
/** Starts only user-approved staged entries; no optional package imports or ambient environment. */
export function createPluginRuntime(input: {
  stateDirectory: string;
  workspaceDirectory: string;
  runtimeId: string;
  enableProfile?(
    profileId: string,
    origin: string,
    packageId: string,
    captureRestore: (restore: () => void) => void,
    /** The reviewed manifest: its tools and suggested child roles are offered once enabled. */
    manifest: PluginManifest,
  ): void;
  profiles(): readonly PluginRuntimeProfile[];
  /**
   * Whether a profile gets plugin host processes. A host is a process per package per profile,
   * so only the profiles in use (the selected session, runs still in flight) are hosted; a
   * profile chosen later is hosted by the refresh its selection triggers. Default: every profile.
   */
  hosted?(profileId: string): boolean;
  /** All durable profile identities, including profiles currently refused admission. */
  purgeProfiles(): readonly string[];
  grants?: GrantStore;
  credentials?: NetworkCredentialResolver;
  consent?: {
    enforcement: GrantEnforcement;
    request(target: PluginConsentTarget, context: EffectBackendContext): Promise<boolean>;
  };
  /** Pinned, user-approved runtimes (not Node) that packages may declare as managed. */
  managedRuntimes?: RuntimeProvisioner;
  /** Jobs, the editor and secrets the application offers packages. */
  services?: PluginHostServices;
  activate(active: boolean): void;
}) {
  const store = new InstallReceiptStore(input);
  let authorityDatabase: DatabaseSync | undefined;
  const workspaceId = realpathSync(input.workspaceDirectory);
  const authority = (profileId: string): AuthoritySnapshot => {
    authorityDatabase ??= new DatabaseSync(join(input.stateDirectory, "journal.sqlite"), {
      readOnly: true,
    });
    authorityDatabase.exec("BEGIN");
    try {
      return applyGrantCommand(authorityDatabase, { kind: "read", profileId }) as AuthoritySnapshot;
    } finally {
      authorityDatabase.exec("ROLLBACK");
    }
  };
  const granted = (
    instance: PluginHostInstance,
    capability: string,
    snapshot = authority(instance.profileId),
  ) =>
    snapshot.grants.some((grant) =>
      matchesGrant(
        grant,
        instance.profileId,
        workspaceId,
        selector(instance.package.origin, instance.package.id, instance.package.digest, capability),
      ),
    );
  const generations = new PluginGenerationRegistry();
  const registry = new ContributionRegistry(randomUUID(), portableContributionMode);
  const dispatcher = new PluginCommandDispatcher(registry, generations, () =>
    presentation.retire(),
  );
  const events = new PluginEventPublisher();
  const hosts = new Map<string, { host: ProcessPluginHost; instance: PluginHostInstance }>();
  const endedHosts = new WeakSet<ProcessPluginHost>();
  // A process that died on its own is started again; one that keeps dying stops being restarted
  // and says so until a refresh (a profile change, enabling it again) retries it.
  const CRASH_BUDGET = 3;
  const CRASH_WINDOW_MS = 60_000;
  // A package gets this long to register after it is spawned; a loaded machine boots slowly.
  const REGISTRATION_DEADLINE_MS = 30_000;
  const crashes = new Map<string, number[]>();
  const crashHalts = new Map<string, string>();
  const crashed = new Set<string>();
  const restarting = new Set<string>();
  /** Activations (enable, refresh) in flight: a package with no host yet is starting, not failed. */
  let activating = 0;
  let recovering: Promise<void> | undefined;
  let closed = false;
  const disabled = new Set<string>();
  const quiescing = new Set<string>();
  const disableFailures = new Map<string, string[]>();
  const approvingProfiles = new Map<
    string,
    { profileId: string; origin: string; packageId: string }
  >();
  const migrationPath = (origin: string, id: string) =>
    join(
      input.stateDirectory,
      `plugin-migration-${createHash("sha256").update(packageKey(origin, id)).digest("hex")}.json`,
    );
  const migrationRefusal = (origin: string, id: string, schema: number, profileId?: string) => {
    const boundary = readPluginMigrationBoundary(migrationPath(origin, id));
    if (!boundary) return undefined;
    if (boundary.status !== "migrated" || schema !== boundary.schema)
      return `${MIGRATED_DATA_WARNING} Previous-version hosts remain stopped.`;
    if (profileId && boundary.excludedProfiles.includes(profileId))
      return `Profile ${profileId}: plugin state was not migrated because it was disabled or lacked state authority; plugin remains refused for this profile.`;
    return undefined;
  };
  const retirementFailures = new Map<string, { instance: PluginHostInstance; failure: string }>();
  const removing = new Map<string, GraphRevision["packages"][number]>();
  const enabled = (instance: PluginHostInstance) =>
    !disabled.has(packageKey(instance.package.origin, instance.package.id)) &&
    input
      .profiles()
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
  const admitting = (instance: PluginHostInstance) =>
    enabled(instance) && !quiescing.has(instance.instanceId);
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
  /** The secret setting an installed package's reviewed manifest declares under `secretId`. */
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
    return target && admitting(target.instance) && granted(target.instance, "channel")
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
    ? new PluginJobRegistry(input.services.jobs, (instanceId, jobId) =>
        hosts.get(instanceId)?.host.notifyJobStop(jobId),
      )
    : undefined;
  let effects: Promise<PluginEffectLedger> | undefined;
  const effectLedger = () =>
    (effects ??= createPluginEffectLedger({
      ...input,
      host: {
        services: input.services ?? {},
        jobs,
        secrets: { scrubber, declared: declaredSecret },
        responseBytes: (origin, packageId) =>
          generations
            .current()
            .graph.packages.find(
              ({ review }) =>
                review.manifest.identity.origin === origin &&
                review.manifest.identity.id === packageId,
            )?.review.manifest.maxResponseBytes,
      },
      mode: portableContributionMode,
      generations,
      turns: dispatcher.turns,
      nested: dispatcher.nested,
      children: dispatcher.children,
      installedTools: (profileId) => dispatcher.toolNames(profileId),
      presentation,
      destinations,
      credentials:
        input.credentials ??
        (async () => {
          throw new EffectRefusal("unavailable");
        }),
      authority: {
        ...(input.consent
          ? {
              prepare: (...args: Parameters<NonNullable<EffectAuthority["prepare"]>>) => {
                const consent = input.consent;
                if (args[0].kind === "model.request" || args[0].kind === "tool.call")
                  return Promise.resolve({ epoch: args[2], current: () => true });
                if (!consent) throw new EffectRefusal("not-authorized");
                const [effect, context] = args;
                if (context.occurrence.permissionMode === "declared" && !consentEffect(effect)) {
                  const profileId = context.occurrence.instance.profileId;
                  const snapshot = authority(profileId);
                  return Promise.resolve({
                    epoch: revocationEpoch(snapshot),
                    current: () => {
                      const fresh = authority(profileId);
                      return (
                        fresh.incarnation === snapshot.incarnation &&
                        revocationEpoch(fresh) === revocationEpoch(snapshot)
                      );
                    },
                  });
                }
                return pluginConsentPreparation(
                  consent.enforcement,
                  (request, signal) => consent.request(request, signal),
                  (id, revision) => {
                    const destination = destinations.resolve(id, revision);
                    return `${destination.url} (${destination.method}, ${destination.urlPrefix ? "URL-prefix consent" : "exact URL"})`;
                  },
                  (shown) =>
                    shown.kind === "workspace.write"
                      ? describeWrite(input.workspaceDirectory, shown)
                      : shown.kind === "url.open"
                        ? `Open ${shown.url} in your browser`
                        : undefined,
                )(...args);
              },
            }
          : {}),
        current: (occurrence, effect) => {
          if (
            !input.consent &&
            (occurrence.permissionMode === "inherit-profile" || consentEffect(effect))
          )
            throw new EffectRefusal("not-authorized");
          const snapshot = authority(occurrence.instance.profileId);
          const capability = effect.kind === "state.compare-exchange" ? "state.write" : effect.kind;
          const profile = input
            .profiles()
            .find((item) => item.profileId === occurrence.instance.profileId);
          return {
            epoch:
              occurrence.permissionMode === "declared" && !consentEffect(effect)
                ? revocationEpoch(snapshot)
                : snapshot.epoch,
            allowed:
              dispatcher.allowsEffects(occurrence) &&
              (enabled(occurrence.instance) ||
                dispatcher.retainsLoop(occurrence.instance.instanceId)) &&
              hosts.has(occurrence.instance.instanceId) &&
              profile !== undefined &&
              (capability === "model.request" ||
                capability === "tool.call" ||
                profile.permissions === undefined ||
                profile.permissions.includes(capability)) &&
              (occurrence.permissionMode === "inherit-profile" ||
                granted(occurrence.instance, capability, snapshot)),
          };
        },
      },
    }));
  const removal = new PluginRemovalController(store, generations);
  const reusableBinding = (digest: string, profileId: string, retainAll: boolean) => {
    if (!hosts.size) return undefined;
    let selected;
    try {
      selected = generations.current();
    } catch {
      return undefined;
    }
    const pkg = selected.graph.packages.find(({ review }) => review.sha256 === digest);
    if (!retainAll && pkg?.review.manifest.state?.concurrentGenerationWrites !== false)
      return undefined;
    return selected.bindings.find(({ instance }) => {
      const target = hosts.get(instance.instanceId);
      return (
        instance.package.digest === digest &&
        instance.profileId === profileId &&
        generations.selects(instance, selected) &&
        target !== undefined &&
        !endedHosts.has(target.host) &&
        !target.host.removalStatus().failure
      );
    });
  };
  const retainedWriterPackages = new Map<string, Set<string>>();
  const noteExit = (host: ProcessPluginHost, instance: PluginHostInstance) => {
    const reason = host.removalStatus().failure;
    const key = packageKey(instance.package.origin, instance.package.id);
    // A host we shut down ourselves has no failure; the rest died.
    if (closed || reason === undefined || crashHalts.has(key)) return;
    const now = Date.now();
    const recent = [...(crashes.get(key) ?? []).filter((at) => now - at < CRASH_WINDOW_MS), now];
    crashes.set(key, recent);
    if (recent.length > CRASH_BUDGET) {
      crashHalts.set(
        key,
        `stopped ${recent.length - 1} times within a minute (${reason}); restart it to retry`,
      );
      return;
    }
    crashed.add(key);
    recovering ??= recover().finally(() => {
      recovering = undefined;
    });
  };
  const recover = async () => {
    for (let attempt = 1; attempt <= 6 && crashed.size; attempt++) {
      // Let a shutdown we started finish removing its host before judging which ones died; a
      // loaded machine can fail several starts in a row, so back off to ~3 s in total.
      await new Promise((wake) => setTimeout(wake, 50 * 2 ** (attempt - 1)));
      if (closed) return;
      const keys = [...crashed].filter((key) => !disabled.has(key) && !removing.has(key));
      crashed.clear();
      if (!keys.length) return;
      try {
        await api.refresh({ retainUnchangedHosts: true, automatic: true });
      } catch (error) {
        // A busy activation or a failed start: try again, then say why it stayed down.
        for (const key of keys) crashed.add(key);
        if (attempt === 6)
          for (const key of keys)
            crashHalts.set(key, `could not be restarted: ${String(error)}; restart it to retry`);
      }
    }
  };
  const replacesWriters = (
    graph: GraphRevision,
    identity: { origin: string; id: string },
    retainAll = true,
  ) => {
    const pkg = graph.packages.find(
      ({ review }) =>
        review.manifest.identity.origin === identity.origin &&
        review.manifest.identity.id === identity.id,
    );
    const replacing =
      pkg !== undefined &&
      !disabled.has(packageKey(identity.origin, identity.id)) &&
      input
        .profiles()
        .some(
          (profile) =>
            !migrationRefusal(
              identity.origin,
              identity.id,
              pkg.review.manifest.state.schema,
              profile.profileId,
            ) &&
            (approvingProfiles.get(packageKey(identity.origin, identity.id))?.profileId ===
              profile.profileId ||
              profile.packages.some(
                (item) =>
                  item.origin === identity.origin && item.packageId === identity.id && item.enabled,
              )) &&
            !reusableBinding(pkg.review.sha256, profile.profileId, retainAll),
        );
    const previous = store
      .currentGraphRevisionForAdmission()
      .packages.find(
        ({ review }) =>
          review.manifest.identity.origin === identity.origin &&
          review.manifest.identity.id === identity.id,
      )?.review.manifest.state;
    const state = pkg?.review.manifest.state;
    if (
      !replacing &&
      previous &&
      state &&
      !(previous.concurrentGenerationWrites && state.concurrentGenerationWrites) &&
      [...hosts.values()].some(
        ({ instance }) =>
          instance.package.origin === identity.origin && instance.package.id === identity.id,
      )
    ) {
      const retained = retainedWriterPackages.get(graph.revision) ?? new Set<string>();
      retained.add(packageKey(identity.origin, identity.id));
      retainedWriterPackages.set(graph.revision, retained);
    }
    return replacing;
  };
  let ledger: PluginHostReservationModel | undefined;
  const retirements = new Map<string, Promise<void>>();
  const updatePreparations = new Map<string, Promise<void>>();
  const settleDrainedRetirements = () =>
    Promise.all(
      [...retirements.entries()]
        .filter(([generation]) =>
          [...hosts.values()]
            .filter(
              ({ instance }) =>
                instance.generation === generation && !generations.selects(instance),
            )
            .every(({ instance }) =>
              generations.instanceDrained(instance.instanceId, [...hosts.keys()]),
            ),
        )
        .map(([, retirement]) => retirement),
    );
  const retireObsolete = () => {
    presentation.retire();
    const selected = new Set(
      generations.current().bindings.map(({ instance }) => instance.instanceId),
    );
    for (const { instance } of hosts.values()) {
      const generation = instance.generation;
      if (selected.has(instance.instanceId) || retirements.has(generation)) continue;
      const targets = [...hosts.values()].filter(
        (target) =>
          target.instance.generation === generation && !selected.has(target.instance.instanceId),
      );
      for (const target of targets) events.withdrawConnection(target.instance.instanceId);
      const retirement = (async () => {
        await Promise.all(
          targets.map((target) => dispatcher.settleLoops(target.instance.instanceId, false)),
        );
        await Promise.all(
          targets.map((target) => events.settleConnection(target.instance.instanceId)),
        );
        await Promise.all(
          targets.map((target) =>
            generations.whenInstanceDrained(target.instance.instanceId, [...hosts.keys()]),
          ),
        );
        const failures: string[] = [];
        for (const target of targets) {
          const { instance: retiredInstance } = target;
          try {
            const result = await target.host.shutdown("drained");
            if (!["complete", "not_started"].includes(result.cleanup.status))
              throw new Error(`obsolete host cleanup ${result.cleanup.status}`);
            retirementFailures.delete(retiredInstance.instanceId);
            hosts.delete(retiredInstance.instanceId);
            dispatcher.unbind(retiredInstance.instanceId);
            removal.unbind(retiredInstance.instanceId);
          } catch (error) {
            const failure = `${retiredInstance.package.origin}/${retiredInstance.package.id} ${retiredInstance.instanceId} generation ${retiredInstance.generation}: ${String(error)}`;
            retirementFailures.set(retiredInstance.instanceId, {
              instance: retiredInstance,
              failure,
            });
            failures.push(failure);
          }
        }
        if (failures.length) throw new Error(failures.join("; "));
        if (
          ![...hosts.values()].some((target) => target.instance.generation === generation) &&
          generations.drainStatus(generation).drained
        )
          generations.retire(generation);
        retirements.delete(generation);
        retireObsolete();
      })();
      retirements.set(generation, retirement);
      // Keep failed retirement observable at close without an unhandled rejection.
      void retirement.catch(() => {});
    }
  };
  const discard = async (graph: GraphRevision, created?: ReadonlySet<string>) => {
    retainedWriterPackages.delete(graph.revision);
    const targets = [...hosts.values()].filter(
      ({ instance }) =>
        instance.generation === graph.revision && (!created || created.has(instance.instanceId)),
    );
    for (const { host } of targets) host.fence();
    const results = await Promise.allSettled(
      targets.map(async ({ host, instance }) => {
        try {
          const result = await host.shutdown("failed");
          if (!["complete", "not_started"].includes(result.cleanup.status))
            throw new Error(`candidate host cleanup ${result.cleanup.status}`);
          hosts.delete(instance.instanceId);
          dispatcher.unbind(instance.instanceId);
          removal.unbind(instance.instanceId);
        } catch (error) {
          retirementFailures.set(instance.instanceId, { instance, failure: String(error) });
          throw error;
        }
      }),
    );
    generations.discard(graph.revision);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, "candidate cleanup incomplete");
  };
  let migrationCleanupFailure: MigratedPluginDataError | undefined;
  const ready = async (
    graph: GraphRevision,
    resources: ActivationResources,
    retainAll = true,
    restoring = false,
    skipHalted = false,
  ) => {
    if (migrationCleanupFailure) throw migrationCleanupFailure;
    const selectedGraph = store.currentGraphRevisionForAdmission();
    for (const { review } of graph.packages) {
      const refusal = migrationRefusal(
        review.manifest.identity.origin,
        review.manifest.identity.id,
        review.manifest.state.schema,
      );
      if (
        refusal &&
        !selectedGraph.packages.some(({ review: selected }) => selected.sha256 === review.sha256)
      )
        throw new MigratedPluginDataError(new Error(refusal));
    }
    if (retirementFailures.size) {
      const error = new Error(
        [...retirementFailures.values()].map(({ failure }) => failure).join("; "),
      );
      if (
        graph.packages.some(({ review }) =>
          migrationRefusal(
            review.manifest.identity.origin,
            review.manifest.identity.id,
            review.manifest.state.schema,
          ),
        )
      )
        throw new MigratedPluginDataError(error);
      throw error;
    }
    // Process supervision is unused until an installed graph needs readiness.
    const [
      { ProcessPluginHost },
      { PluginHostReservationModel, PluginLimitError, PLUGIN_HOST_MODEL_CAPACITY },
    ] = await Promise.all([import("./process-host.ts"), import("./host-state.ts")]);
    // Candidate readiness overlaps the selected graph; cleanup retains its real reservations.
    ledger ??= new PluginHostReservationModel({
      ...PLUGIN_HOST_MODEL_CAPACITY,
      instancesPerProfile: PLUGIN_HOST_MODEL_CAPACITY.instancesPerProfile * 2,
    });
    await settleDrainedRetirements();
    resources.signal.throwIfAborted();
    const bindings: GenerationBinding[] = restoring
      ? generations.current().bindings.map((binding) =>
          hosts.has(binding.instance.instanceId)
            ? binding
            : {
                ...binding,
                instance: {
                  ...binding.instance,
                  instanceId: randomUUID(),
                  generation: graph.revision,
                },
              },
        )
      : graph.packages
          .filter(
            ({ review }) =>
              review.manifest.entry.kind === "process" &&
              !disabled.has(
                packageKey(review.manifest.identity.origin, review.manifest.identity.id),
              ) &&
              // A crash restart keeps every other halted package down until someone restarts it.
              !(
                skipHalted &&
                !restarting.has(
                  packageKey(review.manifest.identity.origin, review.manifest.identity.id),
                ) &&
                crashHalts.has(
                  packageKey(review.manifest.identity.origin, review.manifest.identity.id),
                )
              ),
          )
          .flatMap(({ review }) =>
            input
              .profiles()
              .filter(
                (profile) =>
                  (input.hosted?.(profile.profileId) ?? true) &&
                  !migrationRefusal(
                    review.manifest.identity.origin,
                    review.manifest.identity.id,
                    review.manifest.state.schema,
                    profile.profileId,
                  ) &&
                  (profile.profileId ===
                    approvingProfiles.get(
                      packageKey(review.manifest.identity.origin, review.manifest.identity.id),
                    )?.profileId ||
                    profile.packages.some(
                      (item) =>
                        item.origin === review.manifest.identity.origin &&
                        item.packageId === review.manifest.identity.id &&
                        item.enabled,
                    )),
              )
              .map((profile) => ({
                instance: {
                  runtimeId: input.runtimeId,
                  instanceId: randomUUID(),
                  profileId: profile.profileId,
                  configRevision: profile.configRevision,
                  generation: graph.revision,
                  stateNamespace: review.manifest.identity.id,
                  package: {
                    origin: review.manifest.identity.origin,
                    id: review.manifest.identity.id,
                    digest: review.sha256,
                    version: (() => {
                      const parts = review.manifest.identity.version.split(".").map(Number);
                      const major = parts[0],
                        minor = parts[1],
                        patch = parts[2];
                      if (major === undefined || minor === undefined || patch === undefined)
                        throw new Error("invalid package version");
                      return { major, minor, patch };
                    })(),
                  },
                },
                handlers: [],
                config: profile.config,
              }))
              .map(
                (binding) =>
                  reusableBinding(
                    binding.instance.package.digest,
                    binding.instance.profileId,
                    retainAll,
                  ) ?? binding,
              ),
          );
    const profileCounts = new Map<string, number>();
    for (const { instance } of bindings) {
      const count = (profileCounts.get(instance.profileId) ?? 0) + 1;
      if (count > PLUGIN_HOST_MODEL_CAPACITY.instancesPerProfile)
        throw new PluginLimitError(count, PLUGIN_HOST_MODEL_CAPACITY.instancesPerProfile);
      profileCounts.set(instance.profileId, count);
    }
    generations.prepare(graph, bindings, restoring);
    if (!restoring) registry.prepare(graph.revision);
    const created = new Set<string>();
    try {
      for (const binding of bindings) {
        if (hosts.has(binding.instance.instanceId)) continue;
        created.add(binding.instance.instanceId);
        resources.signal.throwIfAborted();
        if (
          retainedWriterPackages
            .get(graph.revision)
            ?.has(packageKey(binding.instance.package.origin, binding.instance.package.id))
        )
          throw new Error("retained writer became unavailable before readiness");
        const selected = graph.packages.find(
          ({ review }) => review.sha256 === binding.instance.package.digest,
        );
        if (!selected) throw new Error("prepared package missing");
        const manifest = selected.review.manifest;
        if (manifest.entry.kind !== "process") throw new Error("executable package entry required");
        const directory = realpathSync(selected.directory);
        const args = [...manifest.entry.args];
        let executable: string;
        if (manifest.entry.command === "node") {
          executable = realpathSync(process.execPath);
          if (!args[0] || args[0].startsWith("-")) throw new Error("staged entry required");
          const entry = realpathSync(resolve(directory, args[0]));
          if (relative(directory, entry).startsWith(".."))
            throw new Error("entry escapes staged package");
          args[0] = entry;
        } else {
          executable = realpathSync(resolve(directory, manifest.entry.command));
          if (relative(directory, executable).startsWith(".."))
            throw new Error("executable escapes staged package");
        }
        const permissions = {
          permissionMode: manifest.permissionMode ?? ("declared" as const),
          requestedCapabilities: manifest.requestedCapabilities,
        };
        const capture = (deadline: number): EffectOccurrenceInput => ({
          instance: binding.instance,
          operationId: null,
          runId: null,
          purpose: "observation",
          deadline,
          ...permissions,
          admittedConfig: binding.config,
          registryLease: binding.instance.instanceId,
          permissionCeiling: effectCapabilities.filter(
            (capability) =>
              (manifest.permissionMode === "inherit-profile" ||
                (manifest.requestedCapabilities.includes(capability) &&
                  granted(binding.instance, capability))) &&
              (input
                .profiles()
                .find((profile) => profile.profileId === binding.instance.profileId)
                ?.permissions?.includes(capability) ??
                true),
          ),
        });
        const host = await resources.retainHost(
          ProcessPluginHost.start({
            executable,
            argv: args,
            cwd: directory,
            env: {
              ...managedRuntimeEnvironment(
                manifest.runtimes,
                input.managedRuntimes?.installed() ?? [],
              ),
              SYPI_PLUGIN_PACKAGE: JSON.stringify(binding.instance.package),
              SYPI_PLUGIN_REGISTRY_REVISION: registry.revision,
              SYPI_PLUGIN_WORKSPACE: workspaceId,
              ...hostValueEnvironment(manifest.hostValues, {
                stateDirectory: input.stateDirectory,
                workspaceId,
                packageId: binding.instance.package.id,
                processEnv: process.env,
              }),
            },
            stateRoot: input.stateDirectory,
            instance: binding.instance,
            ledger,
            grants: { revision: randomUUID(), actions: ["handler.invoke", "operation.cancel-own"] },
            readiness: {
              packageCompatible: true,
              currentAuthority: true,
              registrationValidators: true,
            },
            handlers: [],
            effects: await effectLedger(),
            ...(jobs ? { jobs } : {}),
            ...(channels && manifest.channels
              ? {
                  channels: (frame) => {
                    if (channelHost(channelOf(binding.instance)))
                      channels.handle(channelOf(binding.instance), frame);
                  },
                  captureChannel: capture,
                }
              : {}),
            scrub: (value) =>
              scrubber.scrub(binding.instance.package.origin, binding.instance.package.id, value),
            childWork: true,
            events,
            generations,
            contributionMode: portableContributionMode,
            viewProblemChanged: () => presentation.touch(),
            contributions: {
              registry,
              eligible: () =>
                enabled(binding.instance) ||
                (generations.isPrepared(binding.instance.generation) &&
                  approvingProfiles.get(
                    packageKey(binding.instance.package.origin, binding.instance.package.id),
                  )?.profileId === binding.instance.profileId),
              associated: () => true,
            },
            captureOccurrence: (scope, deadline) =>
              dispatcher.captureOccurrence(binding.instance, scope, deadline, permissions),
            captureObservation: (params, deadline, admittedConfig) => {
              if (admittedConfig === undefined) throw new EffectRefusal("stale-scope");
              const result = {
                ...capture(deadline),
                admittedConfig,
                configRevision: params.origin.configRevision,
              };
              if (params.event.context.kind !== "operation") return result;
              const scope = params.event.context.scope;
              return {
                ...result,
                identity: {
                  runtimeId: scope.runtimeId,
                  historyId: scope.historyId,
                  sessionId: scope.sessionId,
                },
                operationId: scope.operationId,
                runId: scope.runId,
              };
            },
          }),
        );
        resources.signal.throwIfAborted();
        hosts.set(binding.instance.instanceId, { host, instance: binding.instance });
        void host.completed.then(() => {
          endedHosts.add(host);
          jobs?.closeInstance(binding.instance.instanceId);
          channels?.closeInstance(binding.instance.instanceId);
          noteExit(host, binding.instance);
          return undefined;
        });
        removal.bind({ host, instance: binding.instance });
        dispatcher.bind({
          host,
          instance: binding.instance,
          eligible: () => admitting(binding.instance),
        });
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            host.ready.then(() => host.registered),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("package registration deadline")),
                REGISTRATION_DEADLINE_MS,
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        if (channels && manifest.channels) channels.attach(channelOf(binding.instance));
      }
    } catch (error) {
      await discard(graph, created);
      throw error;
    }
  };
  const host: PluginManagementHost = {
    activeCommands() {
      return input.profiles().flatMap(({ profileId }) =>
        dispatcher.discover(profileId).flatMap(({ key, descriptor }) =>
          descriptor.kind === "command"
            ? [
                {
                  profileId,
                  origin: key.origin,
                  packageId: key.packageId,
                  contributionId: key.contributionId,
                  name: descriptor.name,
                },
              ]
            : [],
        ),
      );
    },
    async approvePermissions(review, receipt, user, profileId) {
      const profile = input.profiles().find((item) => item.profileId === profileId);
      if (!profile) throw new Error("approving profile unavailable");
      const grants = input.grants;
      const offers: ConsentOffer[] = [];
      if (review.manifest.permissionMode !== "inherit-profile") {
        if (!grants) throw new Error("grant store unavailable");
        const snapshot = await grants.read(profileId);
        for (const capability of review.manifest.requestedCapabilities)
          offers.push({
            approvalId: randomUUID(),
            consentId: receipt,
            profileId,
            workspaceId,
            incarnation: snapshot.incarnation,
            expectedEpoch: snapshot.epoch,
            userOrigin: user,
            executionId: receipt,
            configRevision: profile.configRevision,
            operationDigest: review.sha256,
            riskRevision: review.sha256,
            scope: { kind: "workspace", workspaceId },
            selector: selector(
              review.manifest.identity.origin,
              review.manifest.identity.id,
              review.sha256,
              capability,
            ),
            grantId: randomUUID(),
            highRiskConfirmed: true,
          });
      }
      const key = packageKey(review.manifest.identity.origin, review.manifest.identity.id);
      const approving = {
        profileId,
        origin: review.manifest.identity.origin,
        packageId: review.manifest.identity.id,
      };
      if (input.enableProfile) approvingProfiles.set(key, approving);
      let receipts: ConsentReceipt[] = [];
      let restoreProfile: (() => void) | undefined;
      const finish = () => {
        approvingProfiles.delete(key);
        attachRunning();
      };
      return {
        publish: async () => {
          if (offers.length && grants)
            receipts = await grants.approve(offers, new Date().toISOString());
          input.enableProfile?.(
            profileId,
            approving.origin,
            approving.packageId,
            (restore) => {
              restoreProfile = restore;
            },
            review.manifest,
          );
        },
        rollback: async () => {
          try {
            try {
              restoreProfile?.();
            } catch (error) {
              throw new PluginApprovalRestorationError(error);
            }
            if (receipts.length && grants)
              await grants.withdrawApproval(receipts, new Date().toISOString());
          } finally {
            finish();
          }
        },
        finish,
      };
    },
    activation: {
      qualification: {
        hostProtocol: "1.1.0",
        platform: `${process.platform}-${process.arch}`,
        // Evaluated per read so a runtime provisioned after startup qualifies without restart.
        get runtimes() {
          return {
            ...installedRuntimeVersions(input.managedRuntimes?.installed() ?? []),
            node: process.versions.node,
          };
        },
      },
      stateSchema: (identity, selectedSchema) =>
        readPluginMigrationBoundary(migrationPath(identity.origin, identity.id))?.schema ??
        selectedSchema,
      migrate: async (graph, resources) => {
        if (migrationCleanupFailure) throw migrationCleanupFailure;
        const current = generations.current();
        generations.prepare(graph, []);
        try {
          for (const { review, directory } of graph.packages) {
            const manifest = review.manifest;
            const previousPackage = current.graph.packages.find(
              ({ review: installed }) =>
                installed.manifest.identity.origin === manifest.identity.origin &&
                installed.manifest.identity.id === manifest.identity.id,
            );
            if (!previousPackage || previousPackage.review.sha256 === review.sha256) continue;
            const previous = previousPackage?.review.manifest;
            const priorBoundary = readPluginMigrationBoundary(
              migrationPath(manifest.identity.origin, manifest.identity.id),
            );
            if (priorBoundary?.status === "uncertain")
              throw new MigratedPluginDataError(new Error("plugin state schema is uncertain"));
            const previousSchema = priorBoundary?.schema ?? previous?.state.schema;
            if (
              !previousPackage ||
              previousSchema === undefined ||
              previousSchema === manifest.state.schema
            )
              continue;
            if (!manifest.state.migration || !manifest.state.migrateFrom?.includes(previousSchema))
              throw new MigratedPluginDataError(new Error("plugin state migration unavailable"));
            const profiles = input.profiles();
            const authorized = new Set(
              profiles
                .filter(
                  (profile) =>
                    !priorBoundary?.excludedProfiles.includes(profile.profileId) &&
                    !disabled.has(packageKey(manifest.identity.origin, manifest.identity.id)) &&
                    profile.packages.some(
                      (item) =>
                        item.origin === manifest.identity.origin &&
                        item.packageId === manifest.identity.id &&
                        item.enabled,
                    ) &&
                    (["state.read", "state.write"] as const).every(
                      (capability) =>
                        (profile.permissions?.includes(capability) ?? true) &&
                        (manifest.permissionMode === "inherit-profile" ||
                          (manifest.requestedCapabilities.includes(capability) &&
                            authority(profile.profileId).grants.some((grant) =>
                              matchesGrant(
                                grant,
                                profile.profileId,
                                workspaceId,
                                selector(
                                  manifest.identity.origin,
                                  manifest.identity.id,
                                  review.sha256,
                                  capability,
                                ),
                              ),
                            ))),
                    ),
                )
                .map(({ profileId }) => profileId),
            );
            const lease = generations.acquire(
              graph.revision,
              "state-writer",
              "state migration",
              pluginStateWriterIdentity(input.stateDirectory, manifest.identity),
            );
            let reconciled = true;
            try {
              const data = new PrivateEffectState(
                input.stateDirectory,
                input.workspaceDirectory,
              ).packageData(manifest.identity.origin, manifest.identity.id);
              if (data.unattributed)
                throw new Error("unattributed legacy state cannot be migrated safely");
              const boundary = {
                version: 1,
                schema: manifest.state.schema,
                status: "uncertain",
                previousDigest: previousPackage.review.sha256,
                excludedProfiles: [
                  ...new Set([
                    ...(priorBoundary?.excludedProfiles ?? []),
                    ...profiles.map(({ profileId }) => profileId),
                    ...data.namespaces.map(({ profileId }) => profileId),
                  ]),
                ].filter((profileId) => !authorized.has(profileId)),
              };
              const boundaryPath = migrationPath(manifest.identity.origin, manifest.identity.id);
              writePrivateJsonAtomic(boundaryPath, boundary, 65536);
              await runDeclaredStateMigration(
                directory,
                manifest.state.migration,
                {
                  fromSchema: previousSchema,
                  toSchema: manifest.state.schema,
                  documents: data.files
                    .filter(({ owner }) => authorized.has(owner[0] ?? ""))
                    .map(({ path, owner }) => {
                      const [profileId, , , namespace, key] = owner;
                      if (profileId === undefined || namespace === undefined || key === undefined)
                        throw new Error("invalid plugin state ownership");
                      return { path, profileId, namespace, key };
                    }),
                  directories: [...authorized]
                    .map((profileId) => ({
                      profileId,
                      path: join(
                        input.stateDirectory,
                        createHash("sha256")
                          .update(
                            JSON.stringify([
                              input.runtimeId,
                              profileId,
                              manifest.identity.origin,
                              manifest.identity.id,
                              manifest.identity.id,
                            ]),
                          )
                          .digest("hex"),
                      ),
                    }))
                    .filter(({ path }) => existsSync(path)),
                },
                resources.signal,
              );
              writePrivateJsonAtomic(boundaryPath, { ...boundary, status: "migrated" }, 65536);
            } catch (error) {
              if (error instanceof StateMigrationCleanupError) {
                reconciled = false;
                migrationCleanupFailure = new MigratedPluginDataError(error);
              }
              throw new MigratedPluginDataError(error);
            } finally {
              if (reconciled) lease.release();
            }
          }
        } finally {
          generations.discard(graph.revision);
        }
      },
      ready,
      refused: discard,
      generations: {
        registry: generations,
        bindings: (graph) => generations.preparedBindings(graph.revision),
        stateIdentity: (identity) => pluginStateWriterIdentity(input.stateDirectory, identity),
        replacesWriters,
      },
      committed: (graph) => {
        retainedWriterPackages.delete(graph.revision);
        retireObsolete();
        registry.publish(graph.revision);
        activate();
      },
      events,
    },
    captureUpdate(origin, id) {
      // A retained executable is not old update work.
      return [...hosts.values()]
        .filter(({ instance }) => instance.package.origin === origin && instance.package.id === id)
        .map(({ instance }) => instance.instanceId);
    },
    updateCounts(targets) {
      targets = targets.filter((id) => {
        const instance = hosts.get(id)?.instance;
        return instance && (quiescing.has(id) || !generations.selects(instance));
      });
      const revisions = new Set(
        targets.flatMap((target) => {
          const instance = hosts.get(target)?.instance;
          return instance ? [instance.generation] : [];
        }),
      );
      const runs = new Set<string>();
      let writers = 0;
      for (const revision of revisions)
        for (const lease of generations.drainStatus(revision).leases) {
          if (lease.purpose === "state-writer") {
            if (targets.includes(lease.owner)) writers++;
          } else if (lease.purpose === "invocation" || lease.purpose === "queued-work")
            runs.add(lease.owner);
        }
      return { runs: runs.size, writers };
    },
    async settleUpdate(targets, mode) {
      const old = targets.filter((id) => {
        const instance = hosts.get(id)?.instance;
        return instance && (quiescing.has(id) || !generations.selects(instance));
      });
      await Promise.all(old.map((target) => dispatcher.settleLoops(target, mode === "cancel")));
      await Promise.all(
        old.map(async (target) => {
          const preparation = updatePreparations.get(target);
          if (preparation) return preparation;
          await events.settleConnection(target);
          await generations.whenInstanceDrained(target, [...hosts.keys()]);
          const instance = hosts.get(target)?.instance;
          if (instance) await retirements.get(instance.generation);
        }),
      );
    },
    async prepareUpdate(_origin, _id, membership) {
      const targets = membership.flatMap((id) => {
        const target = hosts.get(id);
        return target ? [target] : [];
      });
      for (const { instance } of targets) {
        quiescing.add(instance.instanceId);
        events.withdrawConnection(instance.instanceId);
      }
      presentation.retire();
      activate();
      const preparation = (async () => {
        try {
          await Promise.all(membership.map((target) => dispatcher.settleLoops(target, false)));
          for (const { instance, host: oldHost } of targets) {
            events.withdrawConnection(instance.instanceId);
            await events.settleConnection(instance.instanceId);
            await generations.whenInstanceDrained(instance.instanceId, [...hosts.keys()]);
            const result = await oldHost.shutdown("drained");
            if (!["complete", "not_started"].includes(result.cleanup.status))
              throw new Error(`update host cleanup ${result.cleanup.status}`);
            hosts.delete(instance.instanceId);
            dispatcher.unbind(instance.instanceId);
            removal.unbind(instance.instanceId);
          }
        } finally {
          for (const { instance } of targets) {
            quiescing.delete(instance.instanceId);
            updatePreparations.delete(instance.instanceId);
          }
        }
      })();
      for (const { instance } of targets) updatePreparations.set(instance.instanceId, preparation);
      await preparation;
    },
    async restoreUpdate() {
      const graph = store.currentGraphRevisionForAdmission();
      const resources = store.beginActivation(graph.packages.map(({ review }) => review));
      let restored = false;
      try {
        await ready(graph, resources, true, true);
        generations.restoreBindings(graph);
        registry.publish(graph.revision);
        activate();
        restored = true;
      } finally {
        await resources.release(restored);
      }
    },
    status(origin, id) {
      const failures = [
        ...(() => {
          const schema = store.activeStateSchema(origin, id);
          if (schema === undefined) return [];
          const packageRefusal = migrationRefusal(origin, id, schema);
          if (packageRefusal) return [packageRefusal];
          return input.profiles().flatMap(({ profileId }) => {
            const refusal = migrationRefusal(origin, id, schema, profileId);
            return refusal ? [refusal] : [];
          });
        })(),
        ...(disableFailures.get(packageKey(origin, id)) ?? []),
        ...[...retirementFailures.values()]
          .filter(
            ({ instance }) => instance.package.origin === origin && instance.package.id === id,
          )
          .map(({ failure }) => failure),
      ];
      if (failures.length) return { state: "failed", remaining: failures };
      const halted = crashHalts.get(packageKey(origin, id));
      if (halted && !disabled.has(packageKey(origin, id)))
        return { state: "failed", remaining: [halted] };
      if (disabled.has(packageKey(origin, id))) return { state: "disabled", remaining: [] };
      const selected = [...hosts.values()].filter(
        ({ instance }) =>
          instance.package.origin === origin &&
          instance.package.id === id &&
          generations.selects(instance),
      );
      if (
        !selected.length &&
        !input
          .profiles()
          .some(
            (profile) =>
              (input.hosted?.(profile.profileId) ?? true) &&
              profile.packages.some(
                (item) => item.origin === origin && item.packageId === id && item.enabled,
              ),
          )
      )
        return { state: "disabled", remaining: [] };
      const remaining = selected.flatMap((target) => {
        const status = target.host.removalStatus();
        if (endedHosts.has(target.host)) return [status.failure ?? "host process stopped"];
        return status.failure ? [status.failure] : [];
      });
      // An active package may report a refused view: it stays up with its earlier view.
      if (!selected.length && activating > 0) return { state: "active", remaining: [] };
      return selected.length && !remaining.length
        ? {
            state: "active",
            remaining: selected.flatMap((target) => target.host.removalStatus().viewProblem ?? []),
          }
        : { state: "failed", remaining: remaining.length ? remaining : ["no active host"] };
    },
    async disable(origin, id) {
      disabled.add(packageKey(origin, id));
      presentation.retire();
      const selected = [...hosts.values()].filter(
        ({ instance }) => instance.package.origin === origin && instance.package.id === id,
      );
      for (const target of selected)
        if (!dispatcher.retainsLoop(target.instance.instanceId)) target.host.fence();
      activate();
      const results = await Promise.allSettled(
        selected.map(async (target) => {
          await dispatcher.settleLoops(target.instance.instanceId, false);
          const result = await target.host.shutdown("drained");
          if (!["complete", "not_started"].includes(result.cleanup.status))
            throw new Error(
              `${target.instance.instanceId}: process cleanup ${result.cleanup.status}`,
            );
        }),
      );
      const remaining = results.flatMap((result) =>
        result.status === "rejected" ? [String(result.reason)] : [],
      );
      disableFailures.set(packageKey(origin, id), remaining);
    },
    async enable(origin, id) {
      const release = generations.holdActivation();
      release();
      disabled.delete(packageKey(origin, id));
      disableFailures.delete(packageKey(origin, id));
      const graph = store.currentGraphRevisionForAdmission();
      activating++;
      try {
        const packages = graph.packages.map(({ review, directory }) => ({
          review,
          directory,
          approvalReceipt: store.approve(review, "private-user"),
        }));
        const result = await activateLocalGraph(store, {
          ...host.activation,
          packages,
          requested: packages.map(({ review }) => review.manifest.identity),
        });
        store.acknowledge(result.transactionId);
      } catch (error) {
        disabled.add(packageKey(origin, id));
        throw error;
      } finally {
        activating--;
      }
    },
    purgeData: async (origin, id, recordedProfiles) => {
      if (migrationCleanupFailure) throw migrationCleanupFailure;
      const path = migrationPath(origin, id);
      const boundary = readPluginMigrationBoundary(path);
      const profiles = new Set([
        ...input.purgeProfiles(),
        ...(boundary?.excludedProfiles ?? []),
        ...recordedProfiles,
      ]);
      for (const profileId of profiles)
        rmSync(
          join(
            input.stateDirectory,
            createHash("sha256")
              .update(JSON.stringify([input.runtimeId, profileId, origin, id, id]))
              .digest("hex"),
          ),
          { recursive: true, force: true },
        );
      const historical = readdirSync(input.stateDirectory, { withFileTypes: true }).some(
        (entry) => entry.isDirectory() && /^[a-f0-9]{64}$/u.test(entry.name),
      );
      // Only explicit data deletion, after process and document cleanup, permits a fresh schema.
      rmSync(path, { force: true });
      return historical ? ["unattributed historical directories may remain"] : [];
    },
    remove: async (origin, id, mode, uninstall) => {
      const key = packageKey(origin, id);
      const selected =
        store
          .currentGraphRevisionForAdmission()
          .packages.find(
            ({ review }) =>
              review.manifest.identity.origin === origin && review.manifest.identity.id === id,
          ) ?? removing.get(key);
      if (!selected) throw new Error("package not installed");
      removing.set(key, selected);
      disabled.add(key);
      presentation.retire();
      for (const target of hosts.values())
        if (
          target.instance.package.origin === origin &&
          target.instance.package.id === id &&
          !dispatcher.retainsLoop(target.instance.instanceId)
        )
          target.host.fence();
      activate();
      const settlements = await Promise.allSettled(
        [...hosts.values()]
          .filter(
            (target) =>
              target.instance.package.origin === origin && target.instance.package.id === id,
          )
          .map((target) => dispatcher.settleLoops(target.instance.instanceId, mode === "cancel")),
      );
      const remaining = settlements.flatMap((result) =>
        result.status === "rejected" ? [String(result.reason)] : [],
      );
      if (remaining.length) return { status: "removal-incomplete", remaining };
      try {
        const current = store.currentGraphRevisionForAdmission();
        if (
          current.packages.some(
            ({ review }) =>
              review.manifest.identity.origin === origin && review.manifest.identity.id === id,
          )
        ) {
          const packages = current.packages
            .filter(
              ({ review }) =>
                review.manifest.identity.origin !== origin || review.manifest.identity.id !== id,
            )
            .map(({ review, directory }) => ({
              review,
              directory,
              approvalReceipt: store.approve(review, "private-user"),
            }));
          // Survivors need a live generation matching the durable graph before byte retirement.
          const committed = await activateLocalGraph(store, {
            ...host.activation,
            packages,
            requested: packages.map(({ review }) => review.manifest.identity),
          });
          store.acknowledge(committed.transactionId);
        }
        await settleDrainedRetirements();
      } catch (error) {
        activate();
        return {
          status: "removal-incomplete",
          remaining: [`generation transition: ${String(error)}`],
        };
      }
      const result = await removal.remove({ review: selected.review, mode, uninstall });
      if (result.status === "removed" && uninstall) {
        removing.delete(key);
        disabled.delete(key);
      }
      activate();
      return result;
    },
  };
  const api = {
    dispatcher,
    events,
    channels,
    generations,
    host,
    destinations,
    contributions: { presentation, mode: portableContributionMode },
    async refresh({
      retainUnchangedHosts = false,
      automatic = false,
    }: { retainUnchangedHosts?: boolean; automatic?: boolean } = {}) {
      // Anything but the automatic restart (which keeps its halts) is a fresh start.
      if (!automatic) crashHalts.clear();
      const graph = store.currentGraphRevisionForAdmission();
      if (!graph.packages.length) return;
      const profiles = input.profiles();
      const selected = [...hosts.values()].filter(({ instance }) => generations.selects(instance));
      const expected = graph.packages.flatMap(({ review }) =>
        review.manifest.entry.kind !== "process" ||
        disabled.has(packageKey(review.manifest.identity.origin, review.manifest.identity.id)) ||
        (automatic &&
          !restarting.has(
            packageKey(review.manifest.identity.origin, review.manifest.identity.id),
          ) &&
          crashHalts.has(packageKey(review.manifest.identity.origin, review.manifest.identity.id)))
          ? []
          : profiles.flatMap((profile) =>
              (input.hosted?.(profile.profileId) ?? true) &&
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
              )
                ? [{ profileId: profile.profileId, digest: review.sha256 }]
                : [],
            ),
      );
      const bindingsUnchanged =
        selected.length === expected.length &&
        selected.every(
          ({ host: selectedHost, instance }) =>
            !endedHosts.has(selectedHost) &&
            expected.some(
              (item) =>
                item.profileId === instance.profileId && item.digest === instance.package.digest,
            ),
        );
      // Explicit refresh still replaces concurrent writers when no bindings changed.
      if (retainUnchangedHosts && bindingsUnchanged) {
        activate();
        // Saved settings may have just listed the senders of a package that is already running.
        attachRunning();
        return;
      }
      const packages = graph.packages.map(({ review, directory }) => ({
        review,
        directory,
        approvalReceipt: store.approve(review, "private-user"),
      }));
      const retainAll = retainUnchangedHosts || !bindingsUnchanged;
      activating++;
      try {
        const result = await activateLocalGraph(store, {
          ...host.activation,
          ready: (candidate, resources) => ready(candidate, resources, retainAll, false, automatic),
          generations: {
            registry: generations,
            bindings: (candidate) => generations.preparedBindings(candidate.revision),
            stateIdentity: (identity) => pluginStateWriterIdentity(input.stateDirectory, identity),
            replacesWriters: (candidate, identity) =>
              replacesWriters(candidate, identity, retainAll),
          },
          packages,
          requested: packages.map(({ review }) => review.manifest.identity),
        });
        store.acknowledge(result.transactionId);
      } finally {
        activating--;
      }
      await settleDrainedRetirements();
    },
    /** Retries one halted or failed package; its reason stays until the restart succeeds. */
    async restart(origin: string, id: string) {
      const key = packageKey(origin, id);
      restarting.add(key);
      try {
        await api.refresh({ retainUnchangedHosts: true, automatic: true });
        crashHalts.delete(key);
        crashes.delete(key);
      } finally {
        restarting.delete(key);
      }
    },
    declaredSecret,
    permissions(profileId: string): readonly EffectCapability[] {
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
              ({ instance }) =>
                instance.profileId === profileId &&
                instance.package.digest === review.sha256 &&
                (review.manifest.permissionMode === "inherit-profile" ||
                  granted(instance, capability)) &&
                (input
                  .profiles()
                  .find((profile) => profile.profileId === profileId)
                  ?.permissions?.includes(capability) ??
                  true),
            ),
        ),
      );
    },
    /** Whether this running package was granted `capability` in this profile, by its own manifest and the person's consent. */
    holds(
      profileId: string,
      pkg: { readonly origin: string; readonly id: string },
      capability: EffectCapability,
    ): boolean {
      if (disabled.has(packageKey(pkg.origin, pkg.id))) return false;
      const profile = input.profiles().find((item) => item.profileId === profileId);
      if (profile?.permissions?.includes(capability) === false) return false;
      return generations
        .current()
        .graph.packages.some(
          ({ review }) =>
            review.manifest.identity.origin === pkg.origin &&
            review.manifest.identity.id === pkg.id &&
            review.manifest.requestedCapabilities.includes(capability) &&
            [...hosts.values()].some(
              ({ instance }) =>
                instance.profileId === profileId &&
                instance.package.digest === review.sha256 &&
                granted(instance, capability),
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
    },
    async close() {
      closed = true;
      await Promise.all([...hosts.values()].map((target) => target.host.shutdown("drained")));
      await Promise.all(retirements.values());
      if (authorityDatabase?.isOpen) authorityDatabase.close();
    },
  };
  return api;
}

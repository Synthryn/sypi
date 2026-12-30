import {
  type PluginRuntimeContext,
  type HostFolder,
  packageKey,
  channelOf,
  hostKey,
  hostKeyPackage,
} from "./runtime-context.ts";
import type { createRetirement } from "./runtime-retirement.ts";
import type { ProcessPluginHost } from "./process-host.ts";
import { REGISTRATION_DEADLINE_MS } from "./process-host-state.ts";
import type { PluginHostInstance } from "../../../protocol/src/plugin-host-contract.ts";
import type { GraphRevision, ActivationResources } from "./install-receipts.ts";
import { MigratedPluginDataError } from "./state-migration.ts";
import type { GenerationBinding, PluginGeneration } from "./generations.ts";
import { randomUUID } from "node:crypto";
import { resolve, relative } from "node:path";
import { type EffectOccurrenceInput, EffectRefusal } from "./effects.ts";
import { effectCapabilities, effectLedger } from "./runtime-authority.ts";
import { managedRuntimeEnvironment } from "../provisioning/catalog.ts";
import { hostValueEnvironment } from "./host-values.ts";
import { admittedPackageConfiguration } from "../profiles/plugin-packages.ts";
import { reviewedKey } from "./reviewed-record.ts";
import { confinesPlugin, pluginPlacement } from "./sandbox-placement.ts";
import { portableContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

// A process that died on its own is started again; one that keeps dying stops being restarted
// and says so until a refresh (a profile change, enabling it again) retries it.
const CRASH_BUDGET = 3;
const CRASH_WINDOW_MS = 60_000;

export function createHostSupervisor(
  ctx: PluginRuntimeContext,
  retirement: ReturnType<typeof createRetirement>,
  refresh: (options: { retainUnchangedHosts: boolean; automatic: boolean }) => Promise<void>,
) {
  const { input, store, generations, registry, dispatcher, events, hosts, endedHosts, disabled } =
    ctx;
  const { crashes, crashHalts, crashed, restarting, approvingProfiles, retainedWriterPackages } =
    ctx;
  const { retirementFailures, removing, presentation, scrubber, channels, jobs, removal } = ctx;
  const { updateDrained } = ctx;
  const { launch, granted, enabled, admitting, channelHost, migrationRefusal } = ctx;
  const { hostFolders, hostsProfile, awaitsFolderPermission } = ctx;
  const { settleDrainedRetirements, discard } = retirement;
  // `selected` is read once per pass: copying the whole generation per package made every
  // approval quadratic in the number of installed plugins.
  const reusableBinding = (
    selected: PluginGeneration | undefined,
    digest: string,
    profileId: string,
    folderIdentity: string,
    retainAll: boolean,
  ) => {
    if (!hosts.size || !selected) return undefined;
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
        target.folder.identity === folderIdentity &&
        !endedHosts.has(target.host) &&
        !target.host.removalStatus().failure
      );
    });
  };
  const noteExit = (host: ProcessPluginHost, instance: PluginHostInstance, folder: HostFolder) => {
    const reason = host.removalStatus().failure;
    const key = hostKey(
      folder.identity,
      instance.package.origin,
      instance.package.id,
      instance.profileId,
    );
    // A host we shut down ourselves has no failure; the rest died.
    if (ctx.state.closed || reason === undefined || crashHalts.has(key)) return;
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
    ctx.state.recovering ??= recover().finally(() => {
      ctx.state.recovering = undefined;
    });
  };
  const recover = async () => {
    for (let attempt = 1; attempt <= 6 && crashed.size; attempt++) {
      // Let a shutdown we started finish removing its host before judging which ones died; a
      // loaded machine can fail several starts in a row, so back off to ~3 s in total.
      await new Promise((wake) => setTimeout(wake, 50 * 2 ** (attempt - 1)));
      if (ctx.state.closed) return;
      const keys = [...crashed].filter((key) => {
        const pkg = hostKeyPackage(key);
        return !disabled.has(pkg) && !removing.has(pkg);
      });
      crashed.clear();
      if (!keys.length) return;
      try {
        await refresh({ retainUnchangedHosts: true, automatic: true });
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
    const selected = generations.selectedSnapshot();
    const replacing =
      pkg !== undefined &&
      !disabled.has(packageKey(identity.origin, identity.id)) &&
      hostFolders(pkg.review.manifest).some((folder) =>
        input.profiles(folder.identity).some(
          (profile) =>
            !migrationRefusal(
              identity.origin,
              identity.id,
              pkg.review.manifest.state.schema,
              profile.profileId,
            ) &&
            (approvingProfiles.get(packageKey(identity.origin, identity.id))?.profileId ===
              profile.profileId ||
              // Profiles without a live session start no host, so they replace no writer.
              (hostsProfile(pkg.review.manifest, folder.identity, profile.profileId) &&
                profile.packages.some(
                  (item) =>
                    item.origin === identity.origin &&
                    item.packageId === identity.id &&
                    item.enabled,
                ))) &&
            !awaitsFolderPermission(pkg.review, folder.identity, profile.profileId) &&
            !reusableBinding(
              selected,
              pkg.review.sha256,
              profile.profileId,
              folder.identity,
              retainAll,
            ),
        ),
      );
    const previous = store.activeStateDeclaration(identity.origin, identity.id);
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
  const ready = async (
    graph: GraphRevision,
    resources: ActivationResources,
    retainAll = true,
    // "restore" rebinds the selected graph's hosts; "join" adds a folder's hosts to it.
    mode: "select" | "restore" | "join" = "select",
    skipHalted = false,
  ) => {
    if (ctx.state.migrationCleanupFailure) throw ctx.state.migrationCleanupFailure;
    // The update's own activation (or its restore) starts the drained package again.
    if (!skipHalted) updateDrained.clear();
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
    const [{ ProcessPluginHost }, { PluginHostReservationModel }, { threadPlacement }] =
      await Promise.all([
        import("./process-host.ts"),
        import("./host-reservations.ts"),
        import("./thread-placement.ts"),
      ]);
    // Each Node plugin runs in a thread of the runtime; any other entry, and one the sandbox
    // covers, keeps a process of its own.
    const placement = threadPlacement();
    // Candidate readiness overlaps the selected graph; cleanup retains its real reservations.
    ctx.state.ledger ??= new PluginHostReservationModel();
    await settleDrainedRetirements();
    resources.signal.throwIfAborted();
    const live = generations.selectedSnapshot();
    const restoring = mode === "restore";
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
              ),
          )
          .flatMap(({ review }) =>
            hostFolders(review.manifest).flatMap((folder) =>
              input
                .profiles(folder.identity)
                .filter(
                  (profile) =>
                    // A crash restart keeps every other halted host down until someone restarts it.
                    !(
                      skipHalted &&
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
                    (profile.profileId ===
                      approvingProfiles.get(
                        packageKey(review.manifest.identity.origin, review.manifest.identity.id),
                      )?.profileId ||
                      profile.packages.some(
                        (item) =>
                          item.origin === review.manifest.identity.origin &&
                          item.packageId === review.manifest.identity.id &&
                          item.enabled,
                      )) &&
                    !awaitsFolderPermission(review, folder.identity, profile.profileId),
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
                        // The host protocol carries only major.minor.patch; the digest pins the exact build.
                        const core = review.manifest.identity.version.split(/[-+]/, 1)[0] ?? "";
                        const [major, minor, patch] = core.split(".").map(Number);
                        if (
                          !Number.isInteger(major) ||
                          !Number.isInteger(minor) ||
                          !Number.isInteger(patch) ||
                          major === undefined ||
                          minor === undefined ||
                          patch === undefined
                        )
                          throw new Error("invalid package version");
                        return { major, minor, patch };
                      })(),
                    },
                  },
                  handlers: [],
                  config: profile.config,
                  folder,
                }))
                .flatMap((binding) => {
                  const reused = reusableBinding(
                    live,
                    binding.instance.package.digest,
                    binding.instance.profileId,
                    folder.identity,
                    retainAll,
                  );
                  if (reused) return [reused];
                  // A crash restart keeps running what an update is draining but starts nothing new.
                  return skipHalted &&
                    updateDrained.has(
                      packageKey(binding.instance.package.origin, binding.instance.package.id),
                    )
                    ? []
                    : [binding];
                }),
            ),
          );
    generations.prepare(graph, bindings, mode !== "select");
    if (mode === "select") registry.prepare(graph.revision);
    const created = new Set<string>();
    try {
      for (const binding of bindings) {
        if (hosts.has(binding.instance.instanceId)) continue;
        const folder = binding.folder ?? launch;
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
        const directory = realPath(selected.directory);
        const args = [...manifest.entry.args];
        let executable: string;
        if (manifest.entry.command === "node") {
          executable = realPath(process.execPath);
          if (!args[0] || args[0].startsWith("-")) throw new Error("staged entry required");
          const entry = realPath(resolve(directory, args[0]));
          if (relative(directory, entry).startsWith(".."))
            throw new Error("entry escapes staged package");
          args[0] = entry;
        } else {
          executable = realPath(resolve(directory, manifest.entry.command));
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
                  granted(binding.instance, capability, folder.identity))) &&
              (input
                .profiles(folder.identity)
                .find((profile) => profile.profileId === binding.instance.profileId)
                ?.permissions?.includes(capability) ??
                true),
          ),
        });
        ctx.settingsNotices.delete(
          packageKey(binding.instance.package.origin, binding.instance.package.id),
        );
        const idleHeld = () =>
          dispatcher.retainsLoop(binding.instance.instanceId) ||
          restarting.has(
            packageKey(binding.instance.package.origin, binding.instance.package.id),
          ) ||
          (input.holdsHost?.(binding.instance.instanceId) ?? false);
        const reviewed = reviewedKey(
          input.build ?? "",
          binding.instance,
          portableContributionMode,
          folder.identity,
        );
        const confined = confinesPlugin(binding.instance.package, ctx.store);
        const sandbox = pluginPlacement(manifest, binding.instance.package, folder.root, ctx.store);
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
              SYPI_PLUGIN_WORKSPACE: folder.identity,
              ...hostValueEnvironment(manifest.hostValues, {
                stateDirectory: input.stateDirectory,
                workspaceId: folder.identity,
                packageId: binding.instance.package.id,
                packageOrigin: binding.instance.package.origin,
                processEnv: process.env,
                configuration: admittedPackageConfiguration(
                  binding.config,
                  binding.instance.profileId,
                  binding.instance.package.origin,
                  binding.instance.package.id,
                ),
                notify: (message) =>
                  ctx.settingsNotices.set(
                    packageKey(binding.instance.package.origin, binding.instance.package.id),
                    message,
                  ),
              }),
            },
            stateRoot: input.stateDirectory,
            placement: sandbox ?? placement,
            instance: binding.instance,
            ledger: ctx.state.ledger,
            grants: { revision: randomUUID(), actions: ["handler.invoke", "operation.cancel-own"] },
            readiness: {
              packageCompatible: true,
              currentAuthority: true,
              registrationValidators: true,
            },
            handlers: [],
            effects: await effectLedger(ctx),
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
            idle: { minutes: () => input.idleStopMinutes?.() ?? 0, held: idleHeld },
            wakeEnv: () => ({ SYPI_PLUGIN_REGISTRY_REVISION: registry.revision }),
            ...(reviewed
              ? { record: { key: reviewed, dormant: !manifest.channels && !idleHeld() } }
              : {}),
            events,
            generations,
            contributionMode: portableContributionMode,
            viewProblemChanged: () => presentation.touch(),
            contributions: {
              registry,
              eligible: () =>
                enabled(binding.instance, folder.identity) ||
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
        hosts.set(binding.instance.instanceId, {
          host,
          instance: binding.instance,
          folder,
          confined,
        });
        void host.completed.then(() => {
          endedHosts.add(host);
          jobs?.closeInstance(binding.instance.instanceId);
          channels?.closeInstance(binding.instance.instanceId);
          noteExit(host, binding.instance, folder);
          return undefined;
        });
        removal.bind({ host, instance: binding.instance });
        // A channel package has one host, which serves every folder.
        const serves = (identity: string | undefined) =>
          manifest.channels !== undefined || (identity ?? launch.identity) === folder.identity;
        events.serve(binding.instance.instanceId, serves);
        dispatcher.bind({
          host,
          instance: binding.instance,
          eligible: () => admitting(binding.instance, folder.identity),
          serves,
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
  return { ready, replacesWriters };
}

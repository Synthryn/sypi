import { type PluginRuntimeContext, packageKey, hostKeyPackage } from "./runtime-context.ts";
import type { createHostSupervisor } from "./runtime-hosts.ts";
import type { createRetirement } from "./runtime-retirement.ts";
import {
  type PluginManagementHost,
  PluginApprovalRestorationError,
} from "../service/plugin-management.ts";
import type { ConsentOffer, ConsentReceipt } from "../permissions/grants.ts";
import { randomUUID, createHash } from "node:crypto";
import { selector } from "./runtime-authority.ts";
import { installedRuntimeVersions } from "../provisioning/catalog.ts";
import { readPluginMigrationBoundary, pluginStateWriterIdentity } from "./state-migration.ts";
import { migratePackages } from "./runtime-migration.ts";
import { activateLocalGraph } from "./activation.ts";
import { rmSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The management surface the service uses to approve, update, disable, enable and remove packages. */
export function createPluginManagement(
  ctx: PluginRuntimeContext,
  supervisor: ReturnType<typeof createHostSupervisor>,
  retirement: ReturnType<typeof createRetirement>,
): PluginManagementHost {
  const { input, store, generations, registry, dispatcher, events, hosts, endedHosts, disabled } =
    ctx;
  const {
    crashHalts,
    settingsNotices,
    quiescing,
    disableFailures,
    approvingProfiles,
    retirementFailures,
  } = ctx;
  const { removing, updatePreparations, updateDrained, presentation, removal, retirements } = ctx;
  // An automatic crash recovery holds activation briefly and retries when it finds it busy; a
  // user's activation waits it out instead of failing as busy. The awaited promise clears
  // `recovering` itself, so no exit event can start another one before the caller resumes.
  const settleRecovery = async () => {
    await ctx.state.recovering;
  };
  const { retainedWriterPackages } = ctx;
  const { launch, folders, activate, attachRunning, migrationPath, migrationRefusal } = ctx;
  const { ready, replacesWriters } = supervisor;
  const { discard, retireObsolete, settleDrainedRetirements } = retirement;
  const host: PluginManagementHost = {
    activeCommands() {
      return input.profiles().flatMap(({ profileId }) =>
        dispatcher.discover({ profileId }).flatMap(({ key, descriptor }) =>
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
    async approvePermissions(review, receipt, user, profileId, enable) {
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
            workspaceId: launch.identity,
            incarnation: snapshot.incarnation,
            expectedEpoch: snapshot.epoch,
            userOrigin: user,
            executionId: receipt,
            configRevision: profile.configRevision,
            operationDigest: review.sha256,
            riskRevision: review.sha256,
            // The package is enabled for the whole profile, so its permissions follow it to every folder.
            scope: { kind: "all-workspaces" },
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
      if (enable && input.enableProfile) approvingProfiles.set(key, approving);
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
          if (enable)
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
      migrate: (graph, resources) => migratePackages(ctx, graph, resources),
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
    async prepareUpdate(origin, packageId, membership) {
      const targets = membership.flatMap((id) => {
        const target = hosts.get(id);
        return target ? [target] : [];
      });
      for (const { instance } of targets) {
        quiescing.add(instance.instanceId);
        events.withdrawConnection(instance.instanceId);
      }
      updateDrained.add(packageKey(origin, packageId));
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
      // A closing runtime starts nothing back; the selected receipts bring the old host on the next start.
      if (ctx.state.closed) return;
      const graph = store.currentGraphRevisionForAdmission();
      const resources = store.beginActivation(graph.packages.map(({ review }) => review));
      let restored = false;
      try {
        await ready(graph, resources, true, "restore");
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
      const halted = [...crashHalts].find(
        ([hostId]) => hostKeyPackage(hostId) === packageKey(origin, id),
      )?.[1];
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
        !folders().some((folder) =>
          input.profiles(folder.identity).some(
            (profile) =>
              (input.hosted?.(folder.identity, profile.profileId) ?? true) &&
              profile.packages.some(
                (item) => item.origin === origin && item.packageId === id && item.enabled,
              ) &&
              // A folder still waiting on its permission question owes no host.
              !ctx.heldForFolderPermission(origin, id, folder.identity, profile.profileId),
          ),
        )
      )
        return { state: "disabled", remaining: [] };
      if (!selected.length && store.isDeclarative(origin, id))
        return { state: "active", remaining: [] };
      const remaining = selected.flatMap((target) => {
        const status = target.host.removalStatus();
        if (endedHosts.has(target.host)) return [status.failure ?? "host process stopped"];
        return status.failure ? [status.failure] : [];
      });
      // An active package may report a refused view: it stays up with its earlier view.
      if (!selected.length && ctx.state.activating > 0) return { state: "active", remaining: [] };
      return selected.length && !remaining.length
        ? {
            state: "active",
            remaining: [
              ...[settingsNotices.get(packageKey(origin, id))].flatMap((notice) => notice ?? []),
              ...selected.flatMap((target) => target.host.removalStatus().viewProblem ?? []),
            ],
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
    settleRecovery,
    async enable(origin, id) {
      await settleRecovery();
      const release = generations.holdActivation();
      release();
      disabled.delete(packageKey(origin, id));
      disableFailures.delete(packageKey(origin, id));
      const graph = store.currentGraphRevisionForAdmission();
      ctx.state.activating++;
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
        ctx.state.activating--;
      }
    },
    purgeData: async (origin, id, recordedProfiles) => {
      if (ctx.state.migrationCleanupFailure) throw ctx.state.migrationCleanupFailure;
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
      // Refused before any effect: nothing is fenced or disabled while another pass holds activation.
      // Waiting only on a pending recovery keeps the fence synchronous with the request otherwise.
      if (ctx.state.recovering) await ctx.state.recovering;
      const release = generations.holdActivation();
      release();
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
        // Draining held nothing, so other windows may have changed the graph meanwhile.
        const held = await generations.waitActivation();
        try {
          if (ctx.state.migrationCleanupFailure) throw ctx.state.migrationCleanupFailure;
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
              held,
            });
            store.acknowledge(committed.transactionId);
          }
        } finally {
          // A no-op once activation released it; covers the paths that never reached it.
          held();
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
  return host;
}

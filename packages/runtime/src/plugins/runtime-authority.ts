import {
  type EffectCapability,
  EffectRefusal,
  type EffectAuthority,
  consentEffect,
} from "./effects.ts";
import {
  type GrantSelector,
  type AuthoritySnapshot,
  applyGrantCommand,
  matchesGrant,
  recordedChoice,
} from "../permissions/grants.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { PluginHostInstance } from "../../../protocol/src/plugin-host-contract.ts";
import type { PluginRuntimeContext } from "./runtime-context.ts";
import { createPluginEffectLedger, pluginConsentPreparation } from "./dispatch-effects.ts";
import { portableContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import { describeWrite } from "./backends/workspace-files.ts";

/** Capabilities a package can be granted. */
export const effectCapabilities: readonly EffectCapability[] = [
  "state.read",
  "state.write",
  "presentation.publish",
  "desktop.submit",
  "network.request",
  "job.register",
  "workspace.open",
  "url.open",
  "session.handoff",
  "dialog.ask",
  "workspace.write",
  "secret.read",
  "channel",
  "model.submit",
  "model.background",
  "session.read",
  "session.compact",
  "session.name",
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
  "child.message",
  "child.revive",
  "run.continue",
];
export const selector = (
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

/** Reads a profile's persisted grants from the journal; the read-only handle opens on first use. */
export function createAuthority(stateDirectory: string) {
  let authorityDatabase: DatabaseSync | undefined;
  const read = <T>(query: (database: DatabaseSync) => T): T => {
    authorityDatabase ??= new DatabaseSync(join(stateDirectory, "journal.sqlite"), {
      readOnly: true,
    });
    authorityDatabase.exec("BEGIN");
    try {
      return query(authorityDatabase);
    } finally {
      authorityDatabase.exec("ROLLBACK");
    }
  };
  const authority = (profileId: string) =>
    read(
      (database) => applyGrantCommand(database, { kind: "read", profileId }) as AuthoritySnapshot,
    );
  /** The person's answer to the offer `approvalId`, if any. */
  const answered = (approvalId: string) => read((database) => recordedChoice(database, approvalId));
  const granted = (
    instance: PluginHostInstance,
    capability: string,
    folderIdentity: string,
    snapshot = authority(instance.profileId),
  ) =>
    snapshot.grants.some((grant) =>
      matchesGrant(
        grant,
        instance.profileId,
        folderIdentity,
        selector(instance.package.origin, instance.package.id, instance.package.digest, capability),
      ),
    );
  return {
    authority,
    granted,
    answered,
    close: () => {
      if (authorityDatabase?.isOpen) authorityDatabase.close();
    },
  };
}

/** The effect ledger every package host shares, built on first use. */
export function effectLedger(ctx: PluginRuntimeContext) {
  const { input, generations, dispatcher, presentation, destinations, scrubber, jobs, hosts } = ctx;
  const { launch } = ctx;
  const { authority, granted, enabled, declaredSecret } = ctx;
  return (ctx.state.effects ??= createPluginEffectLedger({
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
    installedTools: (instance) =>
      dispatcher.toolNames({
        profileId: instance.profileId,
        workspaceIdentity: (hosts.get(instance.instanceId)?.folder ?? launch).identity,
      }),
    workspaceRoot: (instanceId) => hosts.get(instanceId)?.folder.root,
    presentation,
    destinations,
    ...(input.offline ? { offline: input.offline } : {}),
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
                (shown, { occurrence }) =>
                  shown.kind === "workspace.write"
                    ? describeWrite(
                        (hosts.get(occurrence.instance.instanceId)?.folder ?? launch).root,
                        shown,
                      )
                    : shown.kind === "url.open"
                      ? `Open ${shown.url} in your browser`
                      : shown.kind === "session.handoff"
                        ? `Start a new session from this note: ${shown.note}`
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
        const folder = hosts.get(occurrence.instance.instanceId)?.folder ?? launch;
        const profile = input
          .profiles(folder.identity)
          .find((item) => item.profileId === occurrence.instance.profileId);
        return {
          epoch:
            occurrence.permissionMode === "declared" && !consentEffect(effect)
              ? revocationEpoch(snapshot)
              : snapshot.epoch,
          allowed:
            dispatcher.allowsEffects(occurrence) &&
            (enabled(occurrence.instance, folder.identity) ||
              dispatcher.retainsLoop(occurrence.instance.instanceId)) &&
            hosts.has(occurrence.instance.instanceId) &&
            profile !== undefined &&
            (capability === "model.request" ||
              capability === "tool.call" ||
              profile.permissions === undefined ||
              profile.permissions.includes(capability)) &&
            (occurrence.permissionMode === "inherit-profile" ||
              granted(occurrence.instance, capability, folder.identity, snapshot)),
        };
      },
    },
  }));
}

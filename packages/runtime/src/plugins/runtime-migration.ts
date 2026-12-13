import { join } from "node:path";
import { createHash } from "node:crypto";
import { packageKey, type PluginRuntimeContext } from "./runtime-context.ts";
import {
  readPluginMigrationBoundary,
  MIGRATED_DATA_WARNING,
  MigratedPluginDataError,
  pluginStateWriterIdentity,
  runDeclaredStateMigration,
  StateMigrationCleanupError,
} from "./state-migration.ts";
import type { GraphRevision, ActivationResources } from "./install-receipts.ts";
import { matchesGrant } from "../permissions/grants.ts";
import { selector } from "./runtime-authority.ts";
import { PrivateEffectState } from "./effects.ts";
import { writePrivateJsonAtomic } from "../storage/private-files.ts";
import { existsSync } from "node:fs";
import { PluginRefusal } from "./refusal.ts";

/** The durable boundary a declared state migration leaves for one package. */
export function migrationBoundaries(stateDirectory: string) {
  const migrationPath = (origin: string, id: string) =>
    join(
      stateDirectory,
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
  return { migrationPath, migrationRefusal };
}

/** Runs each changed package's declared state migration for the profiles that authorized it. */
export async function migratePackages(
  ctx: PluginRuntimeContext,
  graph: GraphRevision,
  resources: ActivationResources,
) {
  const { input, generations, disabled, workspaceId, authority, migrationPath } = ctx;
  if (ctx.state.migrationCleanupFailure) throw ctx.state.migrationCleanupFailure;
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
      // Checked before anything is written, so the refusal reaches the user unwrapped; nothing
      // between here and the child launch awaits.
      if (ctx.state.closed) throw new PluginRefusal("closing");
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
          ctx.state.migrationCleanupFailure = new MigratedPluginDataError(error);
        }
        throw new MigratedPluginDataError(error);
      } finally {
        if (reconciled) lease.release();
      }
    }
  } finally {
    generations.discard(graph.revision);
  }
}

import { createHash } from "node:crypto";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import {
  readPluginManifestImpact,
  type PluginManifestDisclosure,
  type ReadPluginManifestImpactInput,
} from "./manifest.ts";
import type { PluginManifestRejectionReason } from "./manifest-values.ts";

type DeclaredInspection = Extract<PluginManifestDisclosure, { status: "disclosed" }>;

export type InstallationInspectionPreview =
  | {
      readonly status: "inspection-only";
      readonly metadataIdentity: {
        readonly kind: "sha256-selected-declared-metadata";
        readonly digest: string;
      };
      readonly declared: DeclaredInspection;
      readonly review: readonly {
        readonly identity: DeclaredInspection["manifests"][number]["identity"];
        readonly signature: "unsigned";
        readonly executionTrust: "user-full-access" | "declarative-only";
        readonly richRenderers: readonly "table"[];
        readonly permissions:
          | { readonly mode: "required"; readonly capabilities: readonly string[] }
          | { readonly mode: "inherit-profile" };
      }[];
      readonly installReady: false;
      readonly authorizesInstallation: false;
      readonly dependencyScope: "declared-metadata-only";
      readonly missing: readonly string[];
    }
  | {
      readonly status: "rejected";
      readonly reason: PluginManifestRejectionReason | "known-secret-bearing-metadata";
    };

function containsKnownSecret(value: unknown, secrets: readonly string[]): boolean {
  if (typeof value === "string")
    return secrets.some((secret) => reflectsSelectedCredential(value, secret));
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, child]) =>
      secrets.some((secret) => reflectsSelectedCredential(key, secret)) ||
      containsKnownSecret(child, secrets),
  );
}

/** Inspect local declarations only; the metadata identity proves neither artifact bytes nor trust. */
export async function inspectPluginInstallation(
  input: ReadPluginManifestImpactInput,
  knownSecrets: readonly string[],
): Promise<InstallationInspectionPreview> {
  if (
    !Array.isArray(knownSecrets) ||
    knownSecrets.length > 256 ||
    knownSecrets.some(
      (secret) => typeof secret !== "string" || secret.length === 0 || secret.length > 4_096,
    )
  ) {
    return Object.freeze({ status: "rejected", reason: "invalid-metadata" });
  }
  // Only the trusted caller supplies secrets; no ambient credentials are inspected.
  const secrets = [...knownSecrets];
  const declared = await readPluginManifestImpact(input);
  if (declared.status === "rejected") return Object.freeze(declared);
  if (containsKnownSecret(declared, secrets)) {
    return Object.freeze({ status: "rejected", reason: "known-secret-bearing-metadata" });
  }

  return Object.freeze({
    status: "inspection-only",
    metadataIdentity: Object.freeze({
      kind: "sha256-selected-declared-metadata",
      digest: `sha256:${createHash("sha256").update(JSON.stringify(declared)).digest("hex")}`,
    }),
    declared,
    review: Object.freeze(
      declared.manifests.map((manifest) =>
        Object.freeze({
          identity: manifest.identity,
          signature: "unsigned" as const,
          executionTrust:
            manifest.entry.kind === "process"
              ? ("user-full-access" as const)
              : ("declarative-only" as const),
          richRenderers: manifest.ui.richRenderers ?? [],
          permissions: Object.freeze(
            manifest.permissionMode === "inherit-profile"
              ? { mode: "inherit-profile" as const }
              : { mode: "required" as const, capabilities: manifest.requestedCapabilities },
          ),
        }),
      ),
    ),
    installReady: false,
    authorizesInstallation: false,
    dependencyScope: "declared-metadata-only",
    missing: Object.freeze([
      "artifact-bytes-and-digest-verification",
      "distribution-and-external-host-graph",
      "runtime-downloads-and-transitive-dependencies",
      "lifecycle-scripts-and-script-trust",
      "authenticated-user-executable-approval",
      "host-authority-and-activation",
    ]),
  });
}

export interface ActivePluginCommand {
  readonly profileId: string;
  readonly origin: string;
  readonly packageId: string;
  readonly contributionId: string;
  readonly name: string;
}
export type PluginRegistryInspection =
  | { readonly status: "unavailable"; readonly scope: "active-plugin-commands" }
  | {
      readonly status: "observed";
      readonly scope: "active-plugin-commands";
      readonly collisions: readonly {
        readonly profileId: string;
        readonly name: string;
        readonly owners: readonly {
          readonly origin: string;
          readonly packageId: string;
          readonly contributionId: string;
        }[];
      }[];
    };

/** Conditional name conflicts if this package is enabled in an observed profile. */
export function inspectPluginCommandCollisions(
  manifest: PluginManifest,
  active: readonly ActivePluginCommand[] | undefined,
): PluginRegistryInspection {
  if (!active || active.length > 4096)
    return { status: "unavailable", scope: "active-plugin-commands" };
  const collisions: Extract<
    PluginRegistryInspection,
    { status: "observed" }
  >["collisions"][number][] = [];
  for (const command of manifest.commands) {
    const profiles = new Map<string, ActivePluginCommand[]>();
    for (const item of active) {
      if (
        item.name !== command.name ||
        (item.origin === manifest.identity.origin && item.packageId === manifest.identity.id)
      )
        continue;
      const existing = profiles.get(item.profileId);
      if (existing) existing.push(item);
      else profiles.set(item.profileId, [item]);
    }
    for (const [profileId, commands] of profiles) {
      if (collisions.length >= 4096 || commands.length >= 4096)
        return { status: "unavailable", scope: "active-plugin-commands" };
      collisions.push({
        profileId,
        name: command.name,
        owners: [
          {
            origin: manifest.identity.origin,
            packageId: manifest.identity.id,
            contributionId: command.id,
          },
          ...commands.map(({ origin, packageId, contributionId }) => ({
            origin,
            packageId,
            contributionId,
          })),
        ],
      });
    }
  }
  return { status: "observed", scope: "active-plugin-commands", collisions };
}

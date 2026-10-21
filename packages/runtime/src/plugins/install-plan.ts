import { createHash } from "node:crypto";
import { reflectsSelectedCredential } from "../providers/safe-progress.ts";
import {
  readPluginManifestImpact,
  type PluginManifestDisclosure,
  type PluginManifestRejectionReason,
  type ReadPluginManifestImpactInput,
} from "./manifest.ts";

type DeclaredInspection = Extract<PluginManifestDisclosure, { status: "disclosed" }>;

export type InstallationInspectionPreview =
  | {
      readonly status: "inspection-only";
      readonly metadataIdentity: {
        readonly kind: "sha256-selected-declared-metadata";
        readonly digest: string;
      };
      readonly declared: DeclaredInspection;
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

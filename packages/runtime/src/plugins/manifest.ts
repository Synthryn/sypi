import type {
  PluginManifest,
  PluginManifestIdentity,
  PluginManifestContributionDeclaration,
} from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  type StaticPluginImpact,
  type PluginIdentity,
  type PluginImpactManifest,
  projectStaticPluginImpact,
} from "./impact.ts";
import {
  type PluginManifestRejectionReason,
  object,
  text,
  versionSatisfies,
  reject,
  ManifestRejection,
  MAX_TOTAL_METADATA_BYTES,
} from "./manifest-values.ts";
import { readManifests } from "./manifest-files.ts";
import { sealedManifests, controlFrame, immutable, parseCachedManifest } from "./manifest-cache.ts";
import { parseManifest } from "./manifest-parse.ts";
import { parseControlFrame } from "../../../protocol/src/session-contract.ts";
import { parseIdentity } from "./manifest-declarations.ts";

export interface PluginManifestQualificationInput {
  /** Caller-supplied compatibility values; the reader never probes or invents a host. */
  readonly hostProtocol?: string;
  readonly platform?: string;
  readonly runtimes?: Readonly<Record<string, string>>;
}

type PluginManifestQualification =
  | { readonly status: "matched-supplied-inputs" }
  | { readonly status: "unqualified"; readonly missing: readonly string[] };

export type PluginManifestDisclosure =
  | {
      readonly status: "disclosed";
      readonly manifests: readonly PluginManifest[];
      readonly impact: StaticPluginImpact;
      readonly qualification: PluginManifestQualification;
    }
  | { readonly status: "rejected"; readonly reason: PluginManifestRejectionReason };

export interface ReadPluginManifestImpactInput {
  readonly rootDirectory: string;
  /** Relative metadata paths supplied by the caller; paths from manifests are never followed. */
  readonly manifestPaths: readonly string[];
  readonly requested: readonly PluginManifestIdentity[];
  readonly qualification?: PluginManifestQualificationInput;
}

function pluginIdentity(identity: PluginManifestIdentity): PluginIdentity {
  return {
    namespace: identity.origin,
    id: identity.id,
    version: identity.version,
    ...(identity.digest === undefined ? {} : { digest: identity.digest }),
  };
}

function impactManifest(manifest: PluginManifest): PluginImpactManifest {
  return {
    identity: pluginIdentity(manifest.identity),
    dependencies: manifest.dependencies.map(pluginIdentity),
    commands: manifest.commands.map(({ id }) => id),
    contextBytes: impactContribution(manifest.impact.contextBytes),
    tokens: impactContribution(manifest.impact.tokens),
  };
}

function impactContribution(
  declaration: PluginManifestContributionDeclaration,
): PluginImpactManifest["contextBytes"] {
  // Untrusted metadata cannot establish that a contribution was measured.
  return declaration.status === "measured"
    ? { status: "estimated", value: declaration.value }
    : declaration;
}

function qualificationInput(value: unknown): PluginManifestQualificationInput | undefined {
  const fields = object(value);
  if (!fields) return undefined;
  const allowed = ["hostProtocol", "platform", "runtimes"];
  if (Object.keys(fields).some((key) => !allowed.includes(key))) return undefined;

  const hostProtocol = fields["hostProtocol"];
  const platform = fields["platform"];
  const runtimes = fields["runtimes"];
  const parsedHostProtocol = hostProtocol === undefined ? undefined : text(hostProtocol, 128);
  const parsedPlatform = platform === undefined ? undefined : text(platform);
  if (hostProtocol !== undefined && parsedHostProtocol === undefined) return undefined;
  if (platform !== undefined && parsedPlatform === undefined) return undefined;
  let parsedRuntimes: Readonly<Record<string, string>> | undefined;
  if (runtimes !== undefined) {
    const runtimeValues = object(runtimes);
    if (!runtimeValues || Object.keys(runtimeValues).length > 64) return undefined;
    const entries: [string, string][] = [];
    for (const [kind, version] of Object.entries(runtimeValues)) {
      const parsedKind = text(kind);
      const parsedVersion = text(version, 128);
      if (parsedKind === undefined || parsedVersion === undefined) return undefined;
      entries.push([parsedKind, parsedVersion]);
    }
    parsedRuntimes = Object.fromEntries(entries);
  }
  return {
    ...(parsedHostProtocol === undefined ? {} : { hostProtocol: parsedHostProtocol }),
    ...(parsedPlatform === undefined ? {} : { platform: parsedPlatform }),
    ...(parsedRuntimes === undefined ? {} : { runtimes: parsedRuntimes }),
  };
}

/** The plugin host protocol this runtime speaks. */
export const HOST_PROTOCOL = "1.1.0";

function qualify(
  manifests: readonly PluginManifest[],
  input: PluginManifestQualificationInput | undefined,
): PluginManifestQualification {
  const missing = new Set<string>();
  for (const manifest of manifests) {
    if (input?.hostProtocol === undefined) missing.add("hostProtocol");
    else if (!versionSatisfies(manifest.hostProtocol, input.hostProtocol)) {
      reject("unsupported-host-compatibility");
    }

    if (input?.platform === undefined) missing.add("platform");
    else if (!manifest.platforms.includes(input.platform)) reject("unsupported-platform");

    for (const runtime of manifest.runtimes) {
      const version =
        input?.runtimes !== undefined && Object.hasOwn(input.runtimes, runtime.kind)
          ? input.runtimes[runtime.kind]
          : undefined;
      if (version === undefined) missing.add(`runtime:${runtime.kind}`);
      else if (!versionSatisfies(runtime.range, version)) reject("unsupported-runtime");
    }
  }

  const missingFields = [...missing].toSorted();
  return missingFields.length === 0
    ? { status: "matched-supplied-inputs" }
    : { status: "unqualified", missing: missingFields };
}

/** Read declarative metadata and disclose impact only; nothing is authorized or executed. */
export async function readPluginManifestImpact(
  input: ReadPluginManifestImpactInput,
): Promise<PluginManifestDisclosure> {
  try {
    if (input === null || typeof input !== "object") reject("invalid-metadata");
    const qualification =
      input.qualification === undefined ? undefined : qualificationInput(input.qualification);
    if (input.qualification !== undefined && qualification === undefined) {
      reject("invalid-metadata");
    }
    const manifests = await readManifests(input);
    return validatePluginManifestGraph(manifests, input.requested, qualification);
  } catch (error) {
    return {
      status: "rejected",
      reason: error instanceof ManifestRejection ? error.reason : "invalid-metadata",
    };
  }
}

/** Validate a reviewed graph without reading or executing package code. */
export function validatePluginManifestGraph(
  values: readonly PluginManifest[],
  requestedValues: readonly PluginManifestIdentity[],
  qualification?: PluginManifestQualificationInput,
): PluginManifestDisclosure {
  try {
    if (!Array.isArray(values) || !Array.isArray(requestedValues)) reject("invalid-metadata");
    const qualifiedInput =
      qualification === undefined ? undefined : qualificationInput(qualification);
    if (qualification !== undefined && qualifiedInput === undefined) reject("invalid-metadata");
    let totalBytes = 0;
    const manifests = values.map((value) => {
      const sealed =
        typeof value === "object" && value !== null ? sealedManifests.get(value) : undefined;
      if (sealed) {
        totalBytes += sealed.bytes;
        if (totalBytes > MAX_TOTAL_METADATA_BYTES) reject("limit-exceeded");
        return (sealed.validated ??= parseManifest(
          parseControlFrame(controlFrame(Buffer.from(JSON.stringify(value)))).value,
        ));
      }
      const bytes = Buffer.from(JSON.stringify(value));
      totalBytes += bytes.length;
      if (totalBytes > MAX_TOTAL_METADATA_BYTES) reject("limit-exceeded");
      return parseCachedManifest(bytes);
    });
    const requested = requestedValues.map((value) => {
      const identity = parseIdentity(value);
      if (!identity) reject("invalid-metadata");
      return identity;
    });
    const projection = projectStaticPluginImpact({
      manifests: manifests.map(impactManifest),
      requested: requested.map(pluginIdentity),
    });
    if (projection.status === "rejected") return projection;
    const byId = new Map(
      manifests.map((manifest) => [
        JSON.stringify([manifest.identity.origin, manifest.identity.id]),
        manifest,
      ]),
    );
    const closure = projection.impact.plugins.map((plugin) => {
      const manifest = byId.get(JSON.stringify([plugin.identity.namespace, plugin.identity.id]));
      if (!manifest) reject("invalid-metadata");
      return manifest;
    });
    return immutable({
      status: "disclosed",
      manifests: closure,
      impact: projection.impact,
      qualification: qualify(closure, qualifiedInput),
    });
  } catch (error) {
    return {
      status: "rejected",
      reason: error instanceof ManifestRejection ? error.reason : "invalid-metadata",
    };
  }
}

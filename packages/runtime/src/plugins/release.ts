import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { t } from "tar";
import { catalogManifestMatches, type CatalogEntry } from "./catalog.ts";
import { parseCachedManifest } from "./manifest-cache.ts";
import { isRecord, parseJsonObject } from "../../../protocol/src/value-guards.ts";

/**
 * Dry-run release bundles for first-party optional packages. A bundle describes an already
 * built, catalog-pinned archive: it never builds, signs, uploads or installs anything. Real
 * publication needs explicit owner authorization and a final license/provenance review.
 */
interface ReleaseFiles {
  readonly "release.json": string;
  readonly "compat-fixture.json": string;
  readonly SHA256SUMS: string;
  readonly "README.md": string;
}
export const LIFECYCLE_SCRIPTS: readonly string[] = [
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "preprepare",
  "prepare",
  "postprepare",
  "prepublishOnly",
  "prepack",
  "postpack",
  "preuninstall",
  "uninstall",
  "postuninstall",
];
const SMALL_FILE = 1024 * 1024;

function archiveFiles(path: string, names: ReadonlySet<string>): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  t({
    file: path,
    sync: true,
    onReadEntry(entry) {
      const name = entry.path.replace(/^\.\//u, "");
      if (!names.has(name) || entry.size > SMALL_FILE) return;
      const chunks: Buffer[] = [];
      entry.on("data", (chunk: Buffer) => chunks.push(chunk));
      entry.on("end", () => found.set(name, Buffer.concat(chunks)));
    },
  });
  return found;
}

interface ReleaseInput {
  readonly archivePath: string;
  readonly entry: CatalogEntry;
  /** The package README shipped to authors and users. */
  readonly readme: string;
  readonly sdkVersion: string;
}

/** The names a package.json map field holds; a present field that is not an object is refused. */
function packageFieldNames(metadata: Record<string, unknown>, field: string): string[] {
  const value = metadata[field];
  if (value === undefined) return [];
  if (!isRecord(value)) throw new Error(`Archive package.json ${field} must be an object`);
  return Object.keys(value);
}

/** Throws unless the archive is exactly the catalog-pinned, lifecycle-script-free package. */
export function buildReleaseBundle(input: ReleaseInput): {
  directory: string;
  files: ReleaseFiles;
} {
  const archive = readFileSync(input.archivePath);
  const sha256 = `sha256:${createHash("sha256").update(archive).digest("hex")}`;
  if (sha256 !== input.entry.artifactSha256)
    throw new Error(`Archive differs from the catalog pin: ${input.entry.id}`);
  const inside = archiveFiles(input.archivePath, new Set(["package.json", "plugin-manifest.json"]));
  const manifestBytes = inside.get("plugin-manifest.json");
  const packageBytes = inside.get("package.json");
  if (!manifestBytes || !packageBytes)
    throw new Error("Archive lacks package.json or plugin-manifest.json");
  const manifest = parseCachedManifest(manifestBytes);
  const metadata = parseJsonObject(packageBytes.toString("utf8"), "package.json");
  // The catalog pins the digest of the manifest as written, which parsing may reorder.
  const pinned: unknown = JSON.parse(manifestBytes.toString("utf8"));
  if (!catalogManifestMatches(input.entry, pinned))
    throw new Error(`Archive manifest differs from the catalog pin: ${input.entry.id}`);
  const lifecycle = packageFieldNames(metadata, "scripts").filter((name) =>
    LIFECYCLE_SCRIPTS.includes(name),
  );
  if (lifecycle.length > 0)
    throw new Error(`Package declares install lifecycle scripts: ${lifecycle.join(", ")}`);
  const runtimeDependencies = packageFieldNames(metadata, "dependencies").toSorted();
  const directory = `${input.entry.id}-${input.entry.version}`;
  const archiveName = `sypi-${input.entry.id}-${input.entry.version}.tgz`;
  const release = {
    schemaVersion: 1,
    channel: "dry-run",
    published: false,
    package: {
      id: manifest.identity.id,
      origin: manifest.identity.origin,
      version: manifest.identity.version,
    },
    artifact: { file: archiveName, sha256, bytes: archive.byteLength },
    manifestSha256: input.entry.manifestSha256,
    sourcePin: input.entry.source,
    provenance: {
      label: "unsigned",
      builtBy: "scripts/catalog.mjs (reproducible: stable tar headers and gzip bytes)",
      claim: "Digests establish byte identity only; there is no signature or sandbox.",
    },
    disclosure: {
      access: "full-user-access",
      requestedCapabilities: manifest.requestedCapabilities,
      platforms: manifest.platforms,
      hostProtocol: manifest.hostProtocol,
      runtimes: manifest.runtimes,
      packageDependencies: manifest.dependencies,
      runtimeNpmDependencies: runtimeDependencies,
      installLifecycleScripts: "none",
      impact: manifest.impact,
    },
    compatibility: { sypiSdk: input.sdkVersion, hostProtocol: manifest.hostProtocol },
  };
  const fixture = {
    schemaVersion: 1,
    purpose: "Conformance expectations a host can check without running the package",
    identity: release.package,
    hostProtocol: manifest.hostProtocol,
    entry: manifest.entry,
    commands: manifest.commands.map((command) => command.id).toSorted(),
    tools: manifest.tools.map((tool) => tool.contributionId).toSorted(),
    requestedCapabilities: [...manifest.requestedCapabilities].toSorted(),
  };
  const files = {
    "release.json": `${JSON.stringify(release, null, 2)}\n`,
    "compat-fixture.json": `${JSON.stringify(fixture, null, 2)}\n`,
    SHA256SUMS: `${sha256.slice("sha256:".length)}  ${archiveName}\n`,
    "README.md": `${input.readme}\n\n---\nDry-run release candidate. Not published. Install only from a local .tgz after reviewing the full-user-access disclosure in release.json.\n`,
  } satisfies ReleaseFiles;
  return { directory, files };
}

interface ClosureInput {
  readonly rootPackage: {
    readonly files?: readonly string[];
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly optionalDependencies?: Readonly<Record<string, string>>;
    readonly peerDependencies?: Readonly<Record<string, string>>;
  };
  /** Optional package ids from the catalog. */
  readonly pluginIds: readonly string[];
  /** Relative paths of every file in the built core artifact (`dist/…`). */
  readonly builtFiles: readonly string[];
}

/** Core-artifact gate: no optional plugin code or dependency may ride along, enabled or not. */
export function coreClosureViolations(input: ClosureInput): string[] {
  const problems: string[] = [];
  const names = new Set(input.pluginIds.flatMap((id) => [`@sypi/${id}`, `sypi-${id}`]));
  for (const group of ["dependencies", "optionalDependencies", "peerDependencies"] as const)
    for (const name of Object.keys(input.rootPackage[group] ?? {}))
      if (names.has(name)) problems.push(`${group} includes optional package ${name}`);
  for (const file of input.rootPackage.files ?? [])
    if (/^(?:\.\/)?plugins(?:\/|$)/u.test(file))
      problems.push(`files ships plugin sources: ${file}`);
  // Optional package content would sit at `dist/plugins/<id>/…` or ship its archive; core's own
  // plugin *host* code under `dist/packages/runtime/src/plugins/` is legitimate.
  const pluginDirectory = new RegExp(
    `^(?:dist/)?plugins/(?:${input.pluginIds.join("|")})(?:/|$)`,
    "u",
  );
  for (const path of input.builtFiles)
    if (pluginDirectory.test(path) || input.pluginIds.some((id) => path.includes(`sypi-${id}-`)))
      problems.push(`built artifact contains plugin content: ${path}`);
  return problems;
}

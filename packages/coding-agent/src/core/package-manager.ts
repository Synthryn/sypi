import type { ChildProcess, ChildProcessByStdio } from "node:child_process";
import type { ProviderAuthPackageMode } from "@synthryn/sypi-ai";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { gunzipSync } from "node:zlib";

function getEnv(): NodeJS.ProcessEnv {
  if (process.platform !== "linux" || Object.keys(process.env).length > 0) {
    return process.env;
  }
  try {
    const data = readFileSync("/proc/self/environ", "utf-8");
    const env: NodeJS.ProcessEnv = {};
    for (const entry of data.split("\0")) {
      const idx = entry.indexOf("=");
      if (idx > 0) {
        env[entry.slice(0, idx)] = entry.slice(idx + 1);
      }
    }
    return env;
  } catch {
    return process.env;
  }
}

import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { globSync } from "glob";
import ignore from "ignore";
import { minimatch } from "minimatch";
import { maxSatisfying, rcompare, satisfies, valid, validRange } from "semver";
import { CONFIG_DIR_NAME, getPackageDir, isBunBinary } from "../config.ts";
import { isValidExtensionApiRange } from "../extension-api.ts";
import { spawnProcess } from "../utils/child-process.ts";
import { type GitSource, parseGitUrl } from "../utils/git.ts";
import {
  canonicalizePath,
  isLocalPath,
  markPathIgnoredByCloudSync,
  resolvePath,
} from "../utils/paths.ts";
import { isStdoutTakenOver } from "./output-guard.ts";
import { extensionApiRefusal } from "./extension-api-gate.ts";
import {
  parseSypiPackageManifest,
  type SypiExtensionManifest,
  type SypiPackageManifest,
} from "./package-manifest.ts";
import { extensionGateName, readExtensionGate } from "./profile.ts";
import type { PackageSource, SettingsManager } from "./settings-manager.ts";
import {
  readCatalog,
  readSeedCatalog,
  verifyIntegrity,
  type FetchedIntegrity,
  type IndexEntry,
} from "./catalog/index.ts";

const NETWORK_TIMEOUT_MS = 10000;
// Decompression cap for integrity verification: far above any real extension
// artifact, low enough that a hostile tarball cannot balloon memory.
const MAX_VERIFIED_TARBALL_BYTES = 256 * 1024 * 1024;
const UPDATE_CHECK_CONCURRENCY = 4;
const GIT_UPDATE_CONCURRENCY = 4;

/**
 * The bundled core extension set. There is NO name list: the set IS the
 * bundled core tier — the 28 self-contained, npm-shaped
 * packages staged by `scripts/bundle-extensions.ts` (the 11 legacy ports plus
 * web/mcp/skills and the 14 modern packages). The tier directory is the
 * taxonomy, so the shipped set and the tier cannot drift; the kit directory is
 * scanned at resolve time (see {@link bundledCorePackageSource}) and every
 * staged package loads in place, subject to the profile extension gate and
 * suppression by a user/project/CLI source that provides the same name.
 *
 * The catalog seed's `core` flag remains the view of the MODERN set — see
 * {@link defaultCorePackages} — but it is not the bundled-set selector.
 */
export function defaultCorePackages(): readonly IndexEntry[] {
  return readSeedCatalog().extensions.filter((entry) => entry.core === true);
}

/** Directory name for the bundled core extension kit inside dist or agent state. */
const BUNDLED_EXTENSIONS_DIR_NAME = "bundled-extensions";
/**
 * Embedded-asset name prefix for one bundled extension file. The relative path
 * is encoded with `__` for `/` because Bun keys embedded files by basename.
 */
const BUNDLED_EXTENSIONS_EMBED_PREFIX = "bundled-extensions__";
/**
 * Staging suffix added by scripts/build-binaries.ts so the embedded kit files
 * ride the binary's `--loader=.asset:file` mapping as file assets instead of
 * code entrypoints. The materializer strips it back off.
 */
const BUNDLED_EXTENSIONS_EMBED_SUFFIX = ".asset";
/** Kit file extensions, longest first so the hash boundary match is exact. */
const BUNDLED_EXTENSIONS_EMBED_EXTENSIONS = [".json", ".ts", ".js"] as const;
/** Override for where the bundled extension kit lives (tests and debugging). */
const BUNDLED_EXTENSIONS_ENV = "SYPI_BUNDLED_EXTENSIONS_DIR";

interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function embeddedFiles(): readonly EmbeddedBlob[] | undefined {
  if (typeof process.versions["bun"] !== "string") return undefined;
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const files = (candidate as { embeddedFiles?: unknown }).embeddedFiles;
  return Array.isArray(files) ? (files as readonly EmbeddedBlob[]) : undefined;
}

function bundledExtensionEmbeddedFiles(): readonly EmbeddedBlob[] | undefined {
  const files = embeddedFiles();
  return files?.filter((file) => file.name.startsWith(BUNDLED_EXTENSIONS_EMBED_PREFIX));
}

/**
 * Strip Bun's `-<hash>` content suffix from one embedded-file segment. The hash
 * is appended right after the file's own extension, so its start is found by
 * the fixed `.<ext>-` boundary rather than by guessing the hash's length or
 * charset (Bun currently emits 8 `[a-z0-9]` characters, but that is not part of
 * the decode contract).
 */
function stripBundledExtensionHash(segment: string): string {
  for (const extension of BUNDLED_EXTENSIONS_EMBED_EXTENSIONS) {
    const boundary = `${extension}-`;
    const index = segment.lastIndexOf(boundary);
    if (index !== -1) return segment.slice(0, index + extension.length);
  }
  return segment;
}

/**
 * Decode a Bun embedded-file name back to its kit-relative path and embedded
 * content hash. Build-binaries stages each kit file as
 * `bundled-extensions__<relpath>.<ext>.asset`, and Bun exposes it as
 * `bundled-extensions__<relpath>.<ext>-<hash>.asset`: drop the `.asset`
 * staging suffix, restore `__` to the platform separator, and split the
 * content hash off the final segment (undefined when Bun appended none).
 */
function decodeBundledExtensionEmbeddedName(blobName: string): {
  readonly relativePath: string;
  readonly hash: string | undefined;
} {
  const staged = blobName.endsWith(BUNDLED_EXTENSIONS_EMBED_SUFFIX)
    ? blobName.slice(0, -BUNDLED_EXTENSIONS_EMBED_SUFFIX.length)
    : blobName;
  const segments = staged.slice(BUNDLED_EXTENSIONS_EMBED_PREFIX.length).split("__");
  const last = segments.length - 1;
  const suffixed = segments[last] ?? "";
  const stripped = stripBundledExtensionHash(suffixed);
  segments[last] = stripped;
  const hash = suffixed === stripped ? undefined : suffixed.slice(stripped.length + 1);
  return { relativePath: segments.join(sep), hash };
}

/** Sidecar manifest mapping each materialized kit file to its embedded hash. */
const BUNDLED_EXTENSIONS_HASH_FILE = ".kit-hashes.json";

/**
 * The embedded content hashes recorded when the kit was last materialized.
 * Absent or malformed state reads as empty, which re-materializes every file
 * (this also heals kits written before the manifest existed).
 */
function readBundledExtensionHashes(destinationDir: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(destinationDir, BUNDLED_EXTENSIONS_HASH_FILE), "utf-8"),
    );
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const hashes: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") hashes[key] = value;
    }
    return hashes;
  } catch {
    return {};
  }
}

/**
 * Materialize the embedded bundled extension kit into the agent state root.
 * Extraction is atomic per file (temp file renamed over the destination), so
 * concurrent processes racing to the same file both win safely. The sidecar
 * hash manifest keys staleness: files whose embedded hash is unchanged are
 * left alone, files a newer binary embeds differently are replaced, and
 * manifest-tracked files this build no longer embeds are pruned, so a binary
 * upgrade never keeps loading the previous build's kit. Returns the kit
 * directory, or undefined when this build embeds none.
 */
async function materializeBundledExtensions(agentDir: string): Promise<string | undefined> {
  const files = bundledExtensionEmbeddedFiles();
  if (files === undefined || files.length === 0) return undefined;
  const destinationDir = join(agentDir, BUNDLED_EXTENSIONS_DIR_NAME);
  mkdirSync(destinationDir, { recursive: true });
  const resolvedDestination = resolve(destinationDir);
  const previousHashes = readBundledExtensionHashes(destinationDir);
  const currentHashes: Record<string, string> = {};
  for (const blob of files) {
    const { relativePath, hash } = decodeBundledExtensionEmbeddedName(blob.name);
    const target = join(destinationDir, relativePath);
    // Embedded names are trusted build output; containment is defense-in-depth.
    if (!resolve(target).startsWith(resolvedDestination + sep)) {
      throw new Error(`embedded kit file escapes the kit directory: ${blob.name}`);
    }
    if (hash !== undefined) currentHashes[relativePath] = hash;
    if (existsSync(target) && hash !== undefined && previousHashes[relativePath] === hash) {
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(temporary, Buffer.from(await blob.arrayBuffer()));
      renameSync(temporary, target);
    } catch (error) {
      rmSync(temporary, { force: true });
      if (!existsSync(target)) throw error;
    }
  }
  for (const relativePath of Object.keys(previousHashes)) {
    if (currentHashes[relativePath] !== undefined) continue;
    const stale = join(destinationDir, relativePath);
    // The manifest is mutable on-disk state: never prune outside the kit.
    if (!resolve(stale).startsWith(resolvedDestination + sep)) continue;
    rmSync(stale, { force: true });
  }
  writeFileSync(join(destinationDir, BUNDLED_EXTENSIONS_HASH_FILE), JSON.stringify(currentHashes));
  return existsSync(join(destinationDir, "package.json")) ? destinationDir : undefined;
}

/**
 * Locate the bundled core extension kit for this deployment. A compiled binary
 * materializes its embedded copy; a checkout or npm install reads the copy the
 * package build places under `dist/`.
 */
export async function resolveBundledCoreDir(agentDir: string): Promise<string | undefined> {
  const envDir = process.env[BUNDLED_EXTENSIONS_ENV];
  if (envDir) {
    const resolved = resolve(envDir);
    return existsSync(join(resolved, "package.json")) ? resolved : undefined;
  }
  if (isBunBinary) {
    return materializeBundledExtensions(agentDir);
  }
  const packageDir = getPackageDir();
  for (const candidate of [
    join(packageDir, "dist", BUNDLED_EXTENSIONS_DIR_NAME),
    join(packageDir, BUNDLED_EXTENSIONS_DIR_NAME),
  ]) {
    if (existsSync(join(candidate, "package.json"))) return candidate;
  }
  return undefined;
}

/**
 * Packages staged in the bundled kit that are deliberately NOT in the default
 * bundled set. Both stay installable/opt-in through the package workspace;
 * neither shipped in the legacy binary bundle either.
 *
 * - `sypi-editor` overrides the package-owned composer (composer-editor) with
 *   a boxed variant that drops the composer's status header and key legend;
 *   the package owns that surface, so the restyle stays an opt-in.
 * - `sypi-budget` surfaces cache-accounting receipts (announce) and
 *   fingerprint-change warnings during request flow; its notify banners
 *   disrupt the core streamed-transcript surface, so it stays an opt-in until
 *   that interaction is resolved.
 */
const BUNDLED_OPT_IN_EXCLUDED = new Set(["sypi-editor", "sypi-budget"]);

/**
 * A package source selecting the bundled core extensions staged in the kit
 * directory, or undefined when the kit is empty. The bundled set IS the core/
 * tier: every package directory with a declared extension entry is part of
 * it — except the documented composer-override opt-in (see
 * {@link BUNDLED_OPT_IN_EXCLUDED}) — and the entry is the package manifest's
 * own first `sypi.extensions` declaration (an `index.ts`, an `index.js`, or
 * a nested runtime entry). Object form so the filter machinery selects the
 * core set only.
 */
export function bundledCorePackageSource(bundledDir: string): PackageSource | undefined {
  const entries = bundledCoreEntries(bundledDir);
  if (entries.length === 0) return undefined;
  return { source: bundledDir, extensions: entries };
}

/**
 * The declared extension entries of every package in a bundled kit: one entry
 * per package directory, taken from the package's own manifest so compiled
 * (index.js) and nested (runtime/index.js) entries resolve. Sorted for
 * deterministic selection.
 */
function bundledCoreEntries(bundledDir: string): string[] {
  return readdirSync(bundledDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !BUNDLED_OPT_IN_EXCLUDED.has(entry.name))
    .map((entry) => {
      const name = entry.name;
      try {
        const manifest = JSON.parse(
          readFileSync(join(bundledDir, name, "package.json"), "utf8"),
        ) as { sypi?: { extensions?: unknown } };
        const extensions = manifest.sypi?.extensions;
        if (!Array.isArray(extensions)) return undefined;
        const declared = extensions.find(
          (candidate): candidate is string => typeof candidate === "string",
        );
        if (declared === undefined) return undefined;
        const entryPath = `${name}/${declared}`;
        return existsSync(join(bundledDir, entryPath)) ? entryPath : undefined;
      } catch {
        return undefined;
      }
    })
    .filter((entry): entry is string => entry !== undefined)
    .toSorted();
}

/**
 * The bundled core package sources for a deployment. Never npm-installed:
 * they are local sources resolved in place from the kit directory.
 */
export async function resolveBundledCorePackageSources(agentDir: string): Promise<PackageSource[]> {
  const dir = await resolveBundledCoreDir(agentDir);
  const source = dir === undefined ? undefined : bundledCorePackageSource(dir);
  return source === undefined ? [] : [source];
}

function isOfflineModeEnabled(): boolean {
  const value = process.env["SYPI_OFFLINE"];
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

function isExactNpmVersion(version: string | undefined): boolean {
  return valid(version ?? "") !== null;
}

function getNpmVersionRange(version: string | undefined): string | undefined {
  return version ? (validRange(version) ?? undefined) : undefined;
}

export interface PathMetadata {
  source: string;
  scope: SourceScope;
  origin: "package" | "top-level";
  baseDir?: string;
}

export interface ResolvedResource {
  path: string;
  enabled: boolean;
  metadata: PathMetadata;
}

export interface ResolvedPaths {
  extensions: ResolvedResource[];
  skills: ResolvedResource[];
  prompts: ResolvedResource[];
  themes: ResolvedResource[];
  providerAuth?: ResolvedProviderAuthPackage[];
}

export interface ResolvedProviderAuthPackage extends ResolvedResource {
  readonly provider: string;
  readonly name: string;
  readonly modes: readonly ProviderAuthPackageMode[];
}

export interface MaterializationRequest {
  readonly source: string;
  readonly reason: "missing" | "version-mismatch" | "refresh";
}

export type MaterializationRequirementKind =
  | "external-account"
  | "api-key"
  | "token"
  | "password"
  | "system-tool";

export interface MaterializationRequirement {
  readonly kind: MaterializationRequirementKind;
  readonly name: string;
}

export type MaterializationRequirements =
  | readonly MaterializationRequirement[]
  | { readonly kind: "unknown" };

export interface MaterializationAcceptance {
  readonly type: "accepted";
  readonly request: MaterializationRequest;
  readonly requirements: MaterializationRequirements;
}

export interface RequirementDisclosure {
  readonly request: MaterializationRequest;
  readonly requirements: MaterializationRequirements;
  readonly acceptance: MaterializationAcceptance;
}

export type MaterializationDecision =
  | { readonly action: "install"; readonly evidence: RequirementDisclosure }
  | { readonly action: "skip" }
  | { readonly action: "error"; readonly message?: string };

export type MaterializationHandler = (
  request: MaterializationRequest,
) => Promise<MaterializationDecision>;

export interface ProgressEvent {
  type: "start" | "progress" | "complete" | "error";
  action: "install" | "remove" | "update" | "clone" | "pull";
  source: string;
  message?: string;
}

export type ProgressCallback = (event: ProgressEvent) => void;

export interface PackageUpdate {
  source: string;
  displayName: string;
  type: "npm" | "git";
  scope: Exclude<SourceScope, "temporary">;
}

export interface ConfiguredPackage {
  source: string;
  scope: "user" | "project";
  filtered: boolean;
  installedPath?: string;
}

export interface PackageManager {
  resolve(onMaterialization?: MaterializationHandler): Promise<ResolvedPaths>;
  install(source: string, options?: { local?: boolean }): Promise<void>;
  installAndPersist(source: string, options?: { local?: boolean }): Promise<void>;
  remove(source: string, options?: { local?: boolean }): Promise<void>;
  removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean>;
  update(source?: string): Promise<void>;
  listConfiguredPackages(): ConfiguredPackage[];
  resolveExtensionSources(
    sources: string[],
    options?: {
      local?: boolean;
      temporary?: boolean;
      onMissing?: MaterializationHandler;
    },
  ): Promise<ResolvedPaths>;
  addSourceToSettings(source: string, options?: { local?: boolean }): boolean;
  removeSourceFromSettings(source: string, options?: { local?: boolean }): boolean;
  setProgressCallback(callback: ProgressCallback | undefined): void;
  getInstalledPath(source: string, scope: "user" | "project"): string | undefined;
}

interface PackageManagerOptions {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  /**
   * Bundled core extensions resolved as local sources (never npm-installed),
   * loaded after user/project sources so a user-provided package wins.
   */
  bundledCoreSources?: PackageSource[];
  /**
   * Deterministic npm-to-git fallback resolver for tests; when absent, the
   * installed copy's package.json `repository` field is used.
   */
  npmFallbackResolver?: (source: NpmSource) => GitSource | undefined;
}

type SourceScope = "user" | "project" | "temporary";

type LegacySkipHandler = () => Promise<"skip">;
type InternalMaterializationHandler = (
  request: MaterializationRequest,
) => Promise<MaterializationDecision | "skip">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actualKeys = Reflect.ownKeys(value);
  return actualKeys.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isMaterializationRequirementKind(value: unknown): value is MaterializationRequirementKind {
  switch (value) {
    case "external-account":
    case "api-key":
    case "token":
    case "password":
    case "system-tool":
      return true;
    default:
      return false;
  }
}

function isMaterializationRequirement(value: unknown): value is MaterializationRequirement {
  if (!isRecord(value) || !hasExactKeys(value, ["kind", "name"])) return false;
  return (
    isMaterializationRequirementKind(value["kind"]) &&
    typeof value["name"] === "string" &&
    value["name"].trim() !== ""
  );
}

function isMaterializationRequirements(value: unknown): value is MaterializationRequirements {
  if (Array.isArray(value)) {
    const entryKeys = Reflect.ownKeys(value).filter((key) => key !== "length");
    return entryKeys.length === value.length && value.every(isMaterializationRequirement);
  }
  return isRecord(value) && hasExactKeys(value, ["kind"]) && value["kind"] === "unknown";
}

function isMaterializationRequirementEntries(
  value: MaterializationRequirements,
): value is readonly MaterializationRequirement[] {
  return Array.isArray(value);
}

function materializationRequirementsMatch(
  left: MaterializationRequirements,
  right: MaterializationRequirements,
): boolean {
  const leftIsEntries = isMaterializationRequirementEntries(left);
  const rightIsEntries = isMaterializationRequirementEntries(right);
  if (!leftIsEntries && !rightIsEntries) return left.kind === right.kind;
  if (!leftIsEntries || !rightIsEntries || left.length !== right.length) return false;
  return left.every(
    (requirement, index) =>
      requirement.kind === right[index]?.kind && requirement.name === right[index]?.name,
  );
}

function isMaterializationRequest(value: unknown): value is MaterializationRequest {
  if (!isRecord(value) || !hasExactKeys(value, ["source", "reason"])) return false;
  return (
    typeof value["source"] === "string" &&
    value["source"].trim() !== "" &&
    (value["reason"] === "missing" ||
      value["reason"] === "version-mismatch" ||
      value["reason"] === "refresh")
  );
}

function materializationRequestsMatch(
  left: MaterializationRequest,
  right: MaterializationRequest,
): boolean {
  return left.source === right.source && left.reason === right.reason;
}

/** Validate a receipt before a package operation can materialize a remote source. */
export function isExactMaterializationReceipt(
  value: unknown,
  request: MaterializationRequest,
): value is RequirementDisclosure {
  if (!isRecord(value) || !hasExactKeys(value, ["request", "requirements", "acceptance"]))
    return false;
  if (
    !isMaterializationRequest(value["request"]) ||
    !materializationRequestsMatch(value["request"], request)
  )
    return false;
  if (!isMaterializationRequirements(value["requirements"])) return false;

  const acceptance = value["acceptance"];
  if (!isRecord(acceptance) || !hasExactKeys(acceptance, ["type", "request", "requirements"]))
    return false;
  return (
    acceptance["type"] === "accepted" &&
    isMaterializationRequest(acceptance["request"]) &&
    materializationRequestsMatch(acceptance["request"], request) &&
    isMaterializationRequirements(acceptance["requirements"]) &&
    materializationRequirementsMatch(acceptance["requirements"], value["requirements"])
  );
}

type NpmSource = {
  type: "npm";
  spec: string;
  name: string;
  version?: string;
  range?: string;
  pinned: boolean;
};

type LocalSource = {
  type: "local";
  path: string;
};

type ParsedSource = NpmSource | GitSource | LocalSource;

type InstalledSourceScope = Exclude<SourceScope, "temporary">;

interface ConfiguredUpdateSource {
  source: string;
  scope: InstalledSourceScope;
}

interface NpmUpdateTarget extends ConfiguredUpdateSource {
  parsed: NpmSource;
}

interface GitUpdateTarget extends ConfiguredUpdateSource {
  parsed: GitSource;
}

interface ResourceAccumulator {
  extensions: Map<string, { metadata: PathMetadata; enabled: boolean }>;
  skills: Map<string, { metadata: PathMetadata; enabled: boolean }>;
  prompts: Map<string, { metadata: PathMetadata; enabled: boolean }>;
  themes: Map<string, { metadata: PathMetadata; enabled: boolean }>;
  providerAuth: Map<
    string,
    {
      metadata: PathMetadata;
      enabled: boolean;
      provider: string;
      name: string;
      modes: readonly ProviderAuthPackageMode[];
    }
  >;
}

/**
 * Compute a numeric precedence rank for a resource based on its metadata.
 * Lower rank = higher precedence. Used to sort resolved resources so that
 * name-collision resolution ("first wins") produces the correct outcome.
 *
 * Precedence (highest to lowest):
 *   0  project + settings entry (source: "local", scope: "project")
 *   1  project + auto-discovered (source: "auto", scope: "project")
 *   2  user + settings entry (source: "local", scope: "user")
 *   3  user + auto-discovered (source: "auto", scope: "user")
 *   4  package resource (origin: "package")
 */
function resourcePrecedenceRank(m: PathMetadata): number {
  if (m.origin === "package") return 4;
  const scopeBase = m.scope === "project" ? 0 : 2;
  return scopeBase + (m.source === "local" ? 0 : 1);
}

interface PackageFilter {
  autoload?: boolean;
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

type ResourceType = "extensions" | "skills" | "prompts" | "themes";

const RESOURCE_TYPES: ResourceType[] = ["extensions", "skills", "prompts", "themes"];

const FILE_PATTERNS: Record<ResourceType, RegExp> = {
  extensions: /\.(ts|js)$/,
  skills: /\.md$/,
  prompts: /\.md$/,
  themes: /\.json$/,
};

const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"];

type IgnoreMatcher = ReturnType<typeof ignore>;

function toPosixPath(p: string): string {
  return p.split(sep).join("/");
}

function getHomeDir(): string {
  return process.env["HOME"] || homedir();
}

function canonicalizeExistingPath(path: string): string {
  const resolvedPath = resolve(path);
  const missingSegments: string[] = [];
  let candidate = resolvedPath;
  for (;;) {
    try {
      return resolve(realpathSync(candidate), ...missingSegments.toReversed());
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { readonly code?: unknown }).code
          : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      try {
        if (lstatSync(candidate).isSymbolicLink()) {
          throw new Error(
            `Refusing to use path outside package install root through unresolved symlink: ${candidate}`,
            { cause: error },
          );
        }
      } catch (lstatError) {
        const lstatCode =
          typeof lstatError === "object" && lstatError !== null && "code" in lstatError
            ? (lstatError as { readonly code?: unknown }).code
            : undefined;
        if (lstatCode !== "ENOENT" && lstatCode !== "ENOTDIR") throw lstatError;
      }
      const parent = dirname(candidate);
      if (parent === candidate) return resolvedPath;
      missingSegments.push(basename(candidate));
      candidate = parent;
    }
  }
}

function isContainedPath(root: string, target: string): boolean {
  const pathFromRoot = relative(root, target);
  return (
    pathFromRoot === "" ||
    (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot))
  );
}

function assertManagedPath(root: string, target: string): void {
  const canonicalRoot = canonicalizeExistingPath(root);
  const canonicalTarget = canonicalizeExistingPath(target);
  if (!isContainedPath(canonicalRoot, canonicalTarget)) {
    throw new Error(`Refusing to use path outside package install root: ${target}`);
  }
}

export function getExtensionTempFolder(agentDir: string): string {
  const tempFolder = join(agentDir, "tmp", "extensions");
  assertManagedPath(agentDir, tempFolder);
  mkdirSync(tempFolder, { recursive: true, mode: 0o700 });
  chmodSync(tempFolder, 0o700);
  return tempFolder;
}

function prefixIgnorePattern(line: string, prefix: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#") && !trimmed.startsWith("\\#")) return null;

  let pattern = line;
  let negated = false;

  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith("\\!")) {
    pattern = pattern.slice(1);
  }

  if (pattern.startsWith("/")) {
    pattern = pattern.slice(1);
  }

  const prefixed = prefix ? `${prefix}${pattern}` : pattern;
  return negated ? `!${prefixed}` : prefixed;
}

function addIgnoreRules(ig: IgnoreMatcher, dir: string, rootDir: string): void {
  const relativeDir = relative(rootDir, dir);
  const prefix = relativeDir ? `${toPosixPath(relativeDir)}/` : "";

  for (const filename of IGNORE_FILE_NAMES) {
    const ignorePath = join(dir, filename);
    if (!existsSync(ignorePath)) continue;
    try {
      const content = readFileSync(ignorePath, "utf-8");
      const patterns = content
        .split(/\r?\n/)
        .map((line) => prefixIgnorePattern(line, prefix))
        .filter((line): line is string => Boolean(line));
      if (patterns.length > 0) {
        ig.add(patterns);
      }
    } catch {}
  }
}

function isPattern(s: string): boolean {
  return (
    s.startsWith("!") ||
    s.startsWith("+") ||
    s.startsWith("-") ||
    s.includes("*") ||
    s.includes("?")
  );
}

function isOverridePattern(s: string): boolean {
  return s.startsWith("!") || s.startsWith("+") || s.startsWith("-");
}

function hasGlobPattern(s: string): boolean {
  return s.includes("*") || s.includes("?");
}

function splitPatterns(entries: string[]): { plain: string[]; patterns: string[] } {
  const plain: string[] = [];
  const patterns: string[] = [];
  for (const entry of entries) {
    if (isPattern(entry)) {
      patterns.push(entry);
    } else {
      plain.push(entry);
    }
  }
  return { plain, patterns };
}

function collectFiles(
  dir: string,
  filePattern: RegExp,
  skipNodeModules = true,
  ignoreMatcher?: IgnoreMatcher,
  rootDir?: string,
): string[] {
  const files: string[] = [];
  if (!existsSync(dir)) return files;

  const root = rootDir ?? dir;
  const ig = ignoreMatcher ?? ignore();
  addIgnoreRules(ig, dir, root);

  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (skipNodeModules && entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();

      if (entry.isSymbolicLink()) {
        try {
          const stats = statSync(fullPath);
          isDir = stats.isDirectory();
          isFile = stats.isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(root, fullPath));
      const ignorePath = isDir ? `${relPath}/` : relPath;
      if (ig.ignores(ignorePath)) continue;

      if (isDir) {
        files.push(...collectFiles(fullPath, filePattern, skipNodeModules, ig, root));
      } else if (isFile && filePattern.test(entry.name)) {
        files.push(fullPath);
      }
    }
  } catch {
    // Ignore errors
  }

  return files;
}

type SkillDiscoveryMode = "pi" | "agents";

function collectSkillEntries(
  dir: string,
  mode: SkillDiscoveryMode,
  ignoreMatcher?: IgnoreMatcher,
  rootDir?: string,
): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  const root = rootDir ?? dir;
  const ig = ignoreMatcher ?? ignore();
  addIgnoreRules(ig, dir, root);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });

    for (const entry of dirEntries) {
      if (entry.name !== "SKILL.md") {
        continue;
      }

      const fullPath = join(dir, entry.name);
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          isFile = statSync(fullPath).isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(root, fullPath));
      if (isFile && !ig.ignores(relPath)) {
        entries.push(fullPath);
        return entries;
      }
    }

    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();

      if (entry.isSymbolicLink()) {
        try {
          const stats = statSync(fullPath);
          isDir = stats.isDirectory();
          isFile = stats.isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(root, fullPath));
      if (
        mode === "pi" &&
        dir === root &&
        isFile &&
        entry.name.endsWith(".md") &&
        !ig.ignores(relPath)
      ) {
        entries.push(fullPath);
        continue;
      }

      if (!isDir) continue;
      if (ig.ignores(`${relPath}/`)) continue;

      entries.push(...collectSkillEntries(fullPath, mode, ig, root));
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

function collectAutoSkillEntries(dir: string, mode: SkillDiscoveryMode): string[] {
  return collectSkillEntries(dir, mode);
}

function findGitRepoRoot(startDir: string): string | null {
  let dir = resolve(startDir);
  while (true) {
    if (existsSync(join(dir, ".git"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function collectAncestorAgentsSkillDirs(startDir: string): string[] {
  const skillDirs: string[] = [];
  const resolvedStartDir = resolve(startDir);
  const gitRepoRoot = findGitRepoRoot(resolvedStartDir);

  let dir = resolvedStartDir;
  while (true) {
    skillDirs.push(join(dir, ".agents", "skills"));
    if (gitRepoRoot && dir === gitRepoRoot) {
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return skillDirs;
}

function collectAutoPromptEntries(dir: string): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  const ig = ignore();
  addIgnoreRules(ig, dir, dir);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          isFile = statSync(fullPath).isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(dir, fullPath));
      if (ig.ignores(relPath)) continue;

      if (isFile && entry.name.endsWith(".md")) {
        entries.push(fullPath);
      }
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

function collectAutoThemeEntries(dir: string): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  const ig = ignore();
  addIgnoreRules(ig, dir, dir);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          isFile = statSync(fullPath).isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(dir, fullPath));
      if (ig.ignores(relPath)) continue;

      if (isFile && entry.name.endsWith(".json")) {
        entries.push(fullPath);
      }
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

function readSypiManifestFile(packageJsonPath: string): SypiPackageManifest | null {
  try {
    const parsed = parseSypiPackageManifest(readFileSync(packageJsonPath, "utf-8"));
    return parsed.status === "valid" ? parsed.manifest : null;
  } catch {
    return null;
  }
}

function manifestEntries(
  manifest: SypiPackageManifest,
  resourceType: ResourceType,
): string[] | undefined {
  if (manifest.kind === "product") return undefined;
  if (manifest.kind === "extension") {
    switch (resourceType) {
      case "extensions":
        return manifest.extensions;
      case "skills":
        return manifest.skills;
      case "prompts":
        return manifest.prompts;
      case "themes":
        return manifest.themes;
    }
  }
  switch (resourceType) {
    case "extensions":
      return undefined;
    case "skills":
      return manifest.skills;
    case "prompts":
      return manifest.prompts;
    case "themes":
      return manifest.themes;
  }
}

function resolveExtensionEntries(dir: string): string[] | null {
  const packageJsonPath = join(dir, "package.json");
  if (existsSync(packageJsonPath)) {
    const manifest = readSypiManifestFile(packageJsonPath);
    const extensions = manifest?.kind === "extension" ? manifest.extensions : undefined;
    if (extensions !== undefined) {
      const entries: string[] = [];
      for (const extPath of extensions) {
        const resolvedExtPath = resolve(dir, extPath);
        if (existsSync(resolvedExtPath)) {
          entries.push(resolvedExtPath);
        }
      }
      if (entries.length > 0) {
        return entries;
      }
    }
  }

  const indexTs = join(dir, "index.ts");
  const indexJs = join(dir, "index.js");
  if (existsSync(indexTs)) {
    return [indexTs];
  }
  if (existsSync(indexJs)) {
    return [indexJs];
  }

  return null;
}

function collectAutoExtensionEntries(dir: string): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  // First check if this directory itself has explicit extension entries (package.json or index)
  const rootEntries = resolveExtensionEntries(dir);
  if (rootEntries) {
    return rootEntries;
  }

  // Otherwise, discover extensions from directory contents
  const ig = ignore();
  addIgnoreRules(ig, dir, dir);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();

      if (entry.isSymbolicLink()) {
        try {
          const stats = statSync(fullPath);
          isDir = stats.isDirectory();
          isFile = stats.isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(dir, fullPath));
      const ignorePath = isDir ? `${relPath}/` : relPath;
      if (ig.ignores(ignorePath)) continue;

      if (isFile && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) {
        entries.push(fullPath);
      } else if (isDir) {
        const resolvedEntries = resolveExtensionEntries(fullPath);
        if (resolvedEntries) {
          entries.push(...resolvedEntries);
        }
      }
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

/**
 * Collect resource files from a directory based on resource type.
 * Extensions use smart discovery (index.ts in subdirs), others use recursive collection.
 */
function collectResourceFiles(dir: string, resourceType: ResourceType): string[] {
  if (resourceType === "skills") {
    return collectSkillEntries(dir, "pi");
  }
  if (resourceType === "extensions") {
    return collectAutoExtensionEntries(dir);
  }
  return collectFiles(dir, FILE_PATTERNS[resourceType]);
}

function matchesAnyPattern(filePath: string, patterns: string[], baseDir: string): boolean {
  const rel = toPosixPath(relative(baseDir, filePath));
  const name = basename(filePath);
  const filePathPosix = toPosixPath(filePath);
  const parentDir = name === "SKILL.md" ? dirname(filePath) : undefined;

  return patterns.some((pattern) => {
    const normalizedPattern = toPosixPath(pattern);
    if (
      minimatch(rel, normalizedPattern) ||
      minimatch(name, normalizedPattern) ||
      minimatch(filePathPosix, normalizedPattern)
    ) {
      return true;
    }
    if (parentDir === undefined) return false;
    const parentRel = toPosixPath(relative(baseDir, parentDir));
    const parentName = basename(parentDir);
    const parentDirPosix = toPosixPath(parentDir);
    return (
      minimatch(parentRel, normalizedPattern) ||
      minimatch(parentName, normalizedPattern) ||
      minimatch(parentDirPosix, normalizedPattern)
    );
  });
}

function normalizeExactPattern(pattern: string): string {
  const normalized =
    pattern.startsWith("./") || pattern.startsWith(".\\") ? pattern.slice(2) : pattern;
  return toPosixPath(normalized);
}

function matchesAnyExactPattern(filePath: string, patterns: string[], baseDir: string): boolean {
  if (patterns.length === 0) return false;
  const rel = toPosixPath(relative(baseDir, filePath));
  const name = basename(filePath);
  const filePathPosix = toPosixPath(filePath);
  const parentDir = name === "SKILL.md" ? dirname(filePath) : undefined;

  return patterns.some((pattern) => {
    const normalized = normalizeExactPattern(pattern);
    if (normalized === rel || normalized === filePathPosix) {
      return true;
    }
    if (parentDir === undefined) return false;
    const parentRel = toPosixPath(relative(baseDir, parentDir));
    const parentDirPosix = toPosixPath(parentDir);
    return normalized === parentRel || normalized === parentDirPosix;
  });
}

function getOverridePatterns(entries: string[]): string[] {
  return entries.filter(
    (pattern) => pattern.startsWith("!") || pattern.startsWith("+") || pattern.startsWith("-"),
  );
}

function isEnabledByOverrides(filePath: string, patterns: string[], baseDir: string): boolean {
  const overrides = getOverridePatterns(patterns);
  const excludes = overrides
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  const forceIncludes = overrides
    .filter((pattern) => pattern.startsWith("+"))
    .map((pattern) => pattern.slice(1));
  const forceExcludes = overrides
    .filter((pattern) => pattern.startsWith("-"))
    .map((pattern) => pattern.slice(1));

  let enabled = true;
  if (excludes.length > 0 && matchesAnyPattern(filePath, excludes, baseDir)) {
    enabled = false;
  }
  if (forceIncludes.length > 0 && matchesAnyExactPattern(filePath, forceIncludes, baseDir)) {
    enabled = true;
  }
  if (forceExcludes.length > 0 && matchesAnyExactPattern(filePath, forceExcludes, baseDir)) {
    enabled = false;
  }
  return enabled;
}

/**
 * Apply patterns to paths and return a Set of enabled paths.
 * Pattern types:
 * - Plain patterns: include matching paths
 * - `!pattern`: exclude matching paths
 * - `+path`: force-include exact path (overrides exclusions)
 * - `-path`: force-exclude exact path (overrides force-includes)
 */
function applyPatterns(allPaths: string[], patterns: string[], baseDir: string): Set<string> {
  const includes: string[] = [];
  const excludes: string[] = [];
  const forceIncludes: string[] = [];
  const forceExcludes: string[] = [];

  for (const p of patterns) {
    if (p.startsWith("+")) {
      forceIncludes.push(p.slice(1));
    } else if (p.startsWith("-")) {
      forceExcludes.push(p.slice(1));
    } else if (p.startsWith("!")) {
      excludes.push(p.slice(1));
    } else {
      includes.push(p);
    }
  }

  // Step 1: Apply includes (or all if no includes)
  let result: string[];
  if (includes.length === 0) {
    result = [...allPaths];
  } else {
    result = allPaths.filter((filePath) => matchesAnyPattern(filePath, includes, baseDir));
  }

  // Step 2: Apply excludes
  if (excludes.length > 0) {
    result = result.filter((filePath) => !matchesAnyPattern(filePath, excludes, baseDir));
  }

  // Step 3: Force-include (add back from allPaths, overriding exclusions)
  if (forceIncludes.length > 0) {
    for (const filePath of allPaths) {
      if (!result.includes(filePath) && matchesAnyExactPattern(filePath, forceIncludes, baseDir)) {
        result.push(filePath);
      }
    }
  }

  // Step 4: Force-exclude (remove even if included or force-included)
  if (forceExcludes.length > 0) {
    result = result.filter((filePath) => !matchesAnyExactPattern(filePath, forceExcludes, baseDir));
  }

  return new Set(result);
}

function applyAutoloadDisabledPatterns(
  allPaths: string[],
  patterns: string[],
  baseDir: string,
): Map<string, boolean> {
  const result = new Map<string, boolean>();
  for (const pattern of patterns) {
    const target = pattern.slice(
      pattern.startsWith("+") || pattern.startsWith("-") || pattern.startsWith("!") ? 1 : 0,
    );
    const enabled = !pattern.startsWith("-") && !pattern.startsWith("!");
    const exact = pattern.startsWith("+") || pattern.startsWith("-");
    for (const filePath of allPaths) {
      if (
        exact
          ? matchesAnyExactPattern(filePath, [target], baseDir)
          : matchesAnyPattern(filePath, [target], baseDir)
      ) {
        result.set(filePath, enabled);
      }
    }
  }
  return result;
}

export class DefaultPackageManager implements PackageManager {
  private cwd: string;
  private agentDir: string;
  private settingsManager: SettingsManager;
  private progressCallback: ProgressCallback | undefined;
  private bundledCoreSources: PackageSource[];
  private npmFallbackResolver: ((source: NpmSource) => GitSource | undefined) | undefined;

  constructor(options: PackageManagerOptions) {
    this.cwd = resolvePath(options.cwd);
    this.agentDir = resolvePath(options.agentDir);
    this.settingsManager = options.settingsManager;
    this.bundledCoreSources = options.bundledCoreSources ?? [];
    this.npmFallbackResolver = options.npmFallbackResolver;
  }

  setProgressCallback(callback: ProgressCallback | undefined): void {
    this.progressCallback = callback;
  }

  addSourceToSettings(source: string, options?: { local?: boolean }): boolean {
    const scope: SourceScope = options?.local ? "project" : "user";
    const currentSettings =
      scope === "project"
        ? this.settingsManager.getProjectSettings()
        : this.settingsManager.getGlobalSettings();
    const currentPackages = currentSettings.packages ?? [];
    const normalizedSource = this.normalizePackageSourceForSettings(source, scope);
    const matchIndex = currentPackages.findIndex((existing) =>
      this.packageSourcesMatch(existing, source, scope),
    );
    if (matchIndex !== -1) {
      const existing = currentPackages[matchIndex];
      if (existing === undefined) return false;
      if (this.getPackageSourceString(existing) === normalizedSource) {
        return false;
      }
      const nextPackages = [...currentPackages];
      nextPackages[matchIndex] =
        typeof existing === "string" ? normalizedSource : { ...existing, source: normalizedSource };
      if (scope === "project") {
        this.settingsManager.setProjectPackages(nextPackages);
      } else {
        this.settingsManager.setPackages(nextPackages);
      }
      return true;
    }
    const nextPackages = [...currentPackages, normalizedSource];
    if (scope === "project") {
      this.settingsManager.setProjectPackages(nextPackages);
    } else {
      this.settingsManager.setPackages(nextPackages);
    }
    return true;
  }

  removeSourceFromSettings(source: string, options?: { local?: boolean }): boolean {
    const scope: SourceScope = options?.local ? "project" : "user";
    const currentSettings =
      scope === "project"
        ? this.settingsManager.getProjectSettings()
        : this.settingsManager.getGlobalSettings();
    const currentPackages = currentSettings.packages ?? [];
    const nextPackages = currentPackages.filter(
      (existing) => !this.packageSourcesMatch(existing, source, scope),
    );
    const changed = nextPackages.length !== currentPackages.length;
    if (!changed) {
      return false;
    }
    if (scope === "project") {
      this.settingsManager.setProjectPackages(nextPackages);
    } else {
      this.settingsManager.setPackages(nextPackages);
    }
    return true;
  }

  getInstalledPath(source: string, scope: "user" | "project"): string | undefined {
    const parsed = this.parseSource(source);
    if (parsed.type === "npm") {
      const path = this.getNpmInstallPath(parsed, scope);
      return existsSync(path) ? path : undefined;
    }
    if (parsed.type === "git") {
      const path = this.getGitInstallPath(parsed, scope);
      return existsSync(path) ? path : undefined;
    }
    if (parsed.type === "local") {
      const baseDir = this.getBaseDirForScope(scope);
      const path = this.resolvePathFromBase(parsed.path, baseDir);
      return existsSync(path) ? path : undefined;
    }
    return undefined;
  }

  private emitProgress(event: ProgressEvent): void {
    this.progressCallback?.(event);
  }

  private async withProgress(
    action: ProgressEvent["action"],
    source: string,
    message: string,
    operation: () => Promise<void>,
  ): Promise<void> {
    this.emitProgress({ type: "start", action, source, message });
    try {
      await operation();
      this.emitProgress({ type: "complete", action, source });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.emitProgress({ type: "error", action, source, message: errorMessage });
      throw error;
    }
  }

  resolve(onMaterialization: LegacySkipHandler): Promise<ResolvedPaths>;
  resolve(onMaterialization?: MaterializationHandler): Promise<ResolvedPaths>;
  async resolve(onMaterialization?: InternalMaterializationHandler): Promise<ResolvedPaths> {
    const accumulator = this.createAccumulator();
    const globalSettings = this.settingsManager.getGlobalSettings();
    const projectSettings = this.settingsManager.getProjectSettings();

    // Collect all packages with scope (project first so cwd resources win collisions)
    const allPackages: Array<{ pkg: PackageSource; scope: SourceScope }> = [];
    for (const pkg of projectSettings.packages ?? []) {
      allPackages.push({ pkg, scope: "project" });
    }
    for (const pkg of globalSettings.packages ?? []) {
      allPackages.push({ pkg, scope: "user" });
    }

    // Dedupe: project scope wins over global for same package identity
    const packageSources = this.dedupePackages(allPackages);
    await this.resolvePackageSources(packageSources, accumulator, onMaterialization);
    this.resolveBundledSources(accumulator);

    const globalBaseDir = this.agentDir;
    const projectBaseDir = join(this.cwd, CONFIG_DIR_NAME);

    for (const resourceType of RESOURCE_TYPES) {
      if (resourceType === "extensions") continue;
      const target = this.getTargetMap(accumulator, resourceType);
      const globalEntries = (globalSettings[resourceType] ?? []) as string[];
      const projectEntries = (projectSettings[resourceType] ?? []) as string[];
      this.resolveLocalEntries(
        projectEntries,
        resourceType,
        target,
        {
          source: "local",
          scope: "project",
          origin: "top-level",
        },
        projectBaseDir,
      );
      this.resolveLocalEntries(
        globalEntries,
        resourceType,
        target,
        {
          source: "local",
          scope: "user",
          origin: "top-level",
        },
        globalBaseDir,
      );
    }

    this.addAutoDiscoveredResources(
      accumulator,
      globalSettings,
      projectSettings,
      globalBaseDir,
      projectBaseDir,
    );

    return this.toResolvedPaths(accumulator);
  }

  async resolveExtensionSources(
    sources: string[],
    options?: {
      local?: boolean;
      temporary?: boolean;
      onMissing?: MaterializationHandler;
    },
  ): Promise<ResolvedPaths> {
    const accumulator = this.createAccumulator();
    const scope: SourceScope = options?.temporary
      ? "temporary"
      : options?.local
        ? "project"
        : "user";
    const packageSources = sources.map((source) => ({ pkg: source as PackageSource, scope }));
    await this.resolvePackageSources(packageSources, accumulator, options?.onMissing);
    return this.toResolvedPaths(accumulator);
  }

  listConfiguredPackages(): ConfiguredPackage[] {
    const globalSettings = this.settingsManager.getGlobalSettings();
    const projectSettings = this.settingsManager.getProjectSettings();
    const configuredPackages: ConfiguredPackage[] = [];

    for (const pkg of globalSettings.packages ?? []) {
      const source = typeof pkg === "string" ? pkg : pkg.source;
      const installedPath = this.getInstalledPath(source, "user");
      configuredPackages.push({
        source,
        scope: "user",
        filtered: typeof pkg === "object",
        ...(installedPath === undefined ? {} : { installedPath }),
      });
    }

    for (const pkg of projectSettings.packages ?? []) {
      const source = typeof pkg === "string" ? pkg : pkg.source;
      const installedPath = this.getInstalledPath(source, "project");
      configuredPackages.push({
        source,
        scope: "project",
        filtered: typeof pkg === "object",
        ...(installedPath === undefined ? {} : { installedPath }),
      });
    }

    return configuredPackages;
  }

  async install(source: string, options?: { local?: boolean }): Promise<void> {
    const parsed = this.parseSource(source);
    const scope: SourceScope = options?.local ? "project" : "user";
    this.assertProjectTrustedForScope(scope);
    await this.withProgress("install", source, `Installing ${source}...`, async () => {
      if (parsed.type === "npm") {
        await this.installNpm(parsed, scope, false);
        return;
      }
      if (parsed.type === "git") {
        await this.installGit(parsed, scope);
        return;
      }
      if (parsed.type === "local") {
        const resolved = this.resolvePath(parsed.path);
        if (!existsSync(resolved)) {
          throw new Error(`Path does not exist: ${resolved}`);
        }
        return;
      }
      throw new Error(`Unsupported install source: ${source}`);
    });
  }

  async installAndPersist(source: string, options?: { local?: boolean }): Promise<void> {
    await this.install(source, options);
    this.preflightInstalledExtension(source, options?.local ? "project" : "user");
    this.addSourceToSettings(source, options);
  }

  /**
   * Refuse an installed package before recording it in settings. Manifest paths
   * may name symlinks, so syntactic manifest validation alone cannot establish
   * that the package owns the files it declares.
   */
  private preflightInstalledExtension(source: string, scope: InstalledSourceScope): void {
    const parsedSource = this.parseSource(source);
    const packageRoot =
      parsedSource.type === "local"
        ? this.resolvePath(parsedSource.path)
        : this.getInstalledPath(source, scope);
    if (!packageRoot) {
      throw new Error(`Unable to inspect installed extension: ${source}`);
    }
    const packageJsonPath = join(packageRoot, "package.json");
    let parsed: ReturnType<typeof parseSypiPackageManifest>;
    try {
      parsed = parseSypiPackageManifest(readFileSync(packageJsonPath, "utf-8"));
    } catch {
      throw new Error(
        `${source} has an invalid sypi.extensionApi declaration - set a supported major.minor range`,
      );
    }
    if (parsed.status === "invalid") {
      throw new Error(
        `${source} has an invalid sypi.extensionApi declaration - set a supported major.minor range`,
      );
    }
    if (parsed.status === "absent" || parsed.manifest.kind !== "extension") {
      throw new Error(
        `${source} does not declare sypi.extensionApi - update the extension package for this build`,
      );
    }

    const manifest = parsed.manifest;
    const refusal = extensionApiRefusal(join(packageRoot, "index.ts"), source);
    if (refusal !== undefined) throw new Error(refusal);
    this.assertManifestEntriesOwned(packageRoot, manifest);
  }

  private assertManifestEntriesOwned(packageRoot: string, manifest: SypiExtensionManifest): void {
    const owner = realpathSync(packageRoot);
    const entries = [
      ...(manifest.extensions ?? []),
      ...(manifest.providerAuth ?? []).map((entry) => entry.entry),
      ...(manifest.skills ?? []),
      ...(manifest.prompts ?? []),
      ...(manifest.themes ?? []),
    ];
    for (const entry of entries) {
      const pattern = entry.startsWith("!") ? entry.slice(1) : entry;
      const matches = hasGlobPattern(pattern)
        ? globSync(pattern, { cwd: packageRoot, absolute: true, dot: false, nodir: false })
        : [resolve(packageRoot, pattern)];
      for (const match of matches) {
        if (!existsSync(match)) continue;
        const relativeToOwner = relative(owner, realpathSync(match));
        if (
          relativeToOwner === "" ||
          (!relativeToOwner.startsWith(`..${sep}`) && relativeToOwner !== "..")
        ) {
          continue;
        }
        throw new Error(`${packageRoot} declares an entry outside its package root: ${entry}`);
      }
    }
  }

  async remove(source: string, options?: { local?: boolean }): Promise<void> {
    const parsed = this.parseSource(source);
    const scope: SourceScope = options?.local ? "project" : "user";
    this.assertProjectTrustedForScope(scope);
    await this.withProgress("remove", source, `Removing ${source}...`, async () => {
      if (parsed.type === "npm") {
        await this.uninstallNpm(parsed, scope);
        return;
      }
      if (parsed.type === "git") {
        await this.removeGit(parsed, scope);
        return;
      }
      if (parsed.type === "local") {
        return;
      }
      throw new Error(`Unsupported remove source: ${source}`);
    });
  }

  async removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean> {
    await this.remove(source, options);
    return this.removeSourceFromSettings(source, options);
  }

  async update(source?: string): Promise<void> {
    const globalSettings = this.settingsManager.getGlobalSettings();
    const projectSettings = this.settingsManager.getProjectSettings();
    const identity = source ? this.getPackageIdentity(source) : undefined;
    let matched = false;
    const updateSources: ConfiguredUpdateSource[] = [];

    for (const pkg of globalSettings.packages ?? []) {
      const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
      if (identity && this.getPackageIdentity(sourceStr, "user") !== identity) continue;
      matched = true;
      updateSources.push({ source: sourceStr, scope: "user" });
    }
    for (const pkg of projectSettings.packages ?? []) {
      const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
      if (identity && this.getPackageIdentity(sourceStr, "project") !== identity) continue;
      matched = true;
      updateSources.push({ source: sourceStr, scope: "project" });
    }

    if (source && !matched) {
      throw new Error(
        this.buildNoMatchingPackageMessage(source, [
          ...(globalSettings.packages ?? []),
          ...(projectSettings.packages ?? []),
        ]),
      );
    }

    await this.updateConfiguredSources(updateSources);
  }

  private async updateConfiguredSources(sources: ConfiguredUpdateSource[]): Promise<void> {
    if (isOfflineModeEnabled() || sources.length === 0) {
      return;
    }

    const npmCandidates: NpmUpdateTarget[] = [];
    const gitCandidates: GitUpdateTarget[] = [];

    for (const entry of sources) {
      const parsed = this.parseSource(entry.source);
      // Pinned npm versions are fixed. Pinned git refs are configured checkout targets,
      // so include them to reconcile an existing clone when the configured ref changes.
      if (parsed.type === "npm") {
        if (!parsed.pinned) {
          npmCandidates.push({ ...entry, parsed });
        }
      } else if (parsed.type === "git") {
        gitCandidates.push({ ...entry, parsed });
      }
    }

    const npmCheckTasks = npmCandidates.map((entry) => async () => ({
      entry,
      shouldUpdate: await this.shouldUpdateNpmSource(entry.parsed, entry.scope),
    }));
    const npmCheckResults = await this.runWithConcurrency(npmCheckTasks, UPDATE_CHECK_CONCURRENCY);
    const userNpmUpdates: NpmUpdateTarget[] = [];
    const projectNpmUpdates: NpmUpdateTarget[] = [];
    for (const result of npmCheckResults) {
      if (!result.shouldUpdate) {
        continue;
      }
      if (result.entry.scope === "user") {
        userNpmUpdates.push(result.entry);
      } else {
        projectNpmUpdates.push(result.entry);
      }
    }

    const tasks: Promise<void>[] = [];
    if (userNpmUpdates.length > 0) {
      tasks.push(this.updateNpmBatch(userNpmUpdates, "user"));
    }
    if (projectNpmUpdates.length > 0) {
      tasks.push(this.updateNpmBatch(projectNpmUpdates, "project"));
    }
    if (gitCandidates.length > 0) {
      const gitTasks = gitCandidates.map(
        (entry) => async () =>
          this.withProgress("update", entry.source, `Updating ${entry.source}...`, async () => {
            await this.updateGit(entry.parsed, entry.scope);
          }),
      );
      tasks.push(this.runWithConcurrency(gitTasks, GIT_UPDATE_CONCURRENCY).then(() => undefined));
    }

    await Promise.all(tasks);
  }

  private async shouldUpdateNpmSource(
    source: NpmSource,
    scope: InstalledSourceScope,
  ): Promise<boolean> {
    const installedPath = this.getManagedNpmInstallPath(source, scope);
    const installedVersion = existsSync(installedPath)
      ? this.getInstalledNpmVersion(installedPath)
      : undefined;
    if (!installedVersion) {
      return true;
    }

    try {
      const targetVersion = await this.getLatestNpmVersion(
        source.version ? source.spec : source.name,
        source.range,
      );
      return targetVersion !== installedVersion;
    } catch {
      // Preserve existing update behavior when version lookup fails.
      return true;
    }
  }

  private async updateNpmBatch(
    sources: NpmUpdateTarget[],
    scope: InstalledSourceScope,
  ): Promise<void> {
    if (sources.length === 0) {
      return;
    }

    const firstSource = sources[0];
    if (firstSource === undefined) return;
    const sourceLabel = sources.length === 1 ? firstSource.source : `${scope} npm packages`;
    const message =
      sources.length === 1
        ? `Updating ${firstSource.source}...`
        : `Updating ${scope} npm packages...`;
    const specs = sources.map((entry) =>
      entry.parsed.version ? entry.parsed.spec : `${entry.parsed.name}@latest`,
    );

    await this.withProgress("update", sourceLabel, message, async () => {
      await this.installNpmBatch(specs, scope);
    });
  }

  private async installNpmBatch(specs: string[], scope: InstalledSourceScope): Promise<void> {
    const installRoot = this.getNpmInstallRoot(scope, false);
    this.ensureNpmProject(installRoot);
    await this.runNpmCommand(this.getNpmInstallArgs(specs, installRoot));
  }

  async checkForAvailableUpdates(): Promise<PackageUpdate[]> {
    if (isOfflineModeEnabled()) {
      return [];
    }

    const globalSettings = this.settingsManager.getGlobalSettings();
    const projectSettings = this.settingsManager.getProjectSettings();
    const allPackages: Array<{ pkg: PackageSource; scope: SourceScope }> = [];
    for (const pkg of projectSettings.packages ?? []) {
      allPackages.push({ pkg, scope: "project" });
    }
    for (const pkg of globalSettings.packages ?? []) {
      allPackages.push({ pkg, scope: "user" });
    }

    const packageSources = this.dedupePackages(allPackages);
    const checks = packageSources
      .filter(
        (entry): entry is { pkg: PackageSource; scope: Exclude<SourceScope, "temporary"> } =>
          entry.scope !== "temporary",
      )
      .map((entry) => async (): Promise<PackageUpdate | undefined> => {
        const source = typeof entry.pkg === "string" ? entry.pkg : entry.pkg.source;
        const parsed = this.parseSource(source);
        if (parsed.type === "local" || parsed.pinned) {
          return undefined;
        }

        if (parsed.type === "npm") {
          const installedPath = this.getNpmInstallPath(parsed, entry.scope);
          if (!existsSync(installedPath)) {
            return undefined;
          }
          const hasUpdate = await this.npmHasAvailableUpdate(parsed, installedPath);
          if (!hasUpdate) {
            return undefined;
          }
          return {
            source,
            displayName: parsed.name,
            type: "npm",
            scope: entry.scope,
          };
        }

        const installedPath = this.getGitInstallPath(parsed, entry.scope);
        if (!existsSync(installedPath)) {
          return undefined;
        }
        const hasUpdate = await this.gitHasAvailableUpdate(installedPath);
        if (!hasUpdate) {
          return undefined;
        }
        return {
          source,
          displayName: `${parsed.host}/${parsed.path}`,
          type: "git",
          scope: entry.scope,
        };
      });

    const results = await this.runWithConcurrency(checks, UPDATE_CHECK_CONCURRENCY);
    return results.filter((result): result is PackageUpdate => result !== undefined);
  }

  private async resolvePackageSources(
    sources: Array<{ pkg: PackageSource; scope: SourceScope }>,
    accumulator: ResourceAccumulator,
    onMaterialization?: InternalMaterializationHandler,
  ): Promise<void> {
    for (const { pkg, scope } of sources) {
      const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
      const filter = typeof pkg === "object" ? pkg : undefined;
      const deltaBase = this.findAutoloadDeltaBase(pkg, scope, sources);
      const resolvedSource = deltaBase?.source ?? sourceStr;
      const resolvedScope = deltaBase?.scope ?? scope;
      const parsed = this.parseSource(resolvedSource);
      const metadata: PathMetadata = { source: sourceStr, scope, origin: "package" };

      if (parsed.type === "local") {
        const baseDir = this.getBaseDirForScope(resolvedScope);
        this.resolveLocalExtensionSource(parsed, accumulator, filter, metadata, baseDir, pkg);
        continue;
      }

      const installMissing = async (reason: MaterializationRequest["reason"]): Promise<boolean> => {
        const request: MaterializationRequest = { source: resolvedSource, reason };
        if (!(await this.authorizeMaterialization(request, onMaterialization))) return false;
        await this.installParsedSource(parsed, resolvedScope);
        return true;
      };

      if (parsed.type === "npm") {
        let installedPath = this.getNpmInstallPath(parsed, resolvedScope);
        const needsInstall =
          !existsSync(installedPath) ||
          !(await this.installedNpmMatchesConfiguredVersion(parsed, installedPath));
        if (needsInstall) {
          const installed = await installMissing(
            existsSync(installedPath) ? "version-mismatch" : "missing",
          );
          if (!installed) continue;
          installedPath = this.getNpmInstallPath(parsed, resolvedScope);
          // npm failed and the git fallback installed the package instead.
          if (!existsSync(installedPath)) {
            const fallback = this.resolveNpmGitFallback(
              parsed,
              this.getNpmInstallRoot(resolvedScope, false),
            );
            if (fallback !== undefined) {
              const gitPath = this.getGitInstallPath(fallback, resolvedScope);
              if (existsSync(gitPath)) installedPath = gitPath;
            }
          }
        }
        metadata.baseDir = installedPath;
        this.assertIndexedExtensionApiAgreement(installedPath, pkg);
        this.collectPackageResources(installedPath, accumulator, filter, metadata);
        continue;
      }

      if (parsed.type === "git") {
        const installedPath = this.getGitInstallPath(parsed, resolvedScope);
        if (!existsSync(installedPath)) {
          const installed = await installMissing("missing");
          if (!installed) continue;
        } else if (
          resolvedScope === "temporary" &&
          !parsed.pinned &&
          !isOfflineModeEnabled() &&
          onMaterialization
        ) {
          await this.refreshTemporaryGitSource(parsed, resolvedSource, onMaterialization);
        }
        metadata.baseDir = installedPath;
        this.assertIndexedExtensionApiAgreement(installedPath, pkg);
        this.collectPackageResources(installedPath, accumulator, filter, metadata);
      }
    }
  }

  /**
   * Resolve the bundled core extensions in place. They are local sources and
   * are never npm-installed; each extension passes the profile gate exactly
   * like any other path-based source. A user/project source that provides the
   * same extension name suppresses the bundled copy.
   */
  private resolveBundledSources(accumulator: ResourceAccumulator): void {
    const provided = new Set<string>();
    for (const path of accumulator.extensions.keys()) {
      provided.add(extensionGateName(path));
    }
    for (const source of this.bundledCoreSources) {
      const sourceStr = typeof source === "string" ? source : source.source;
      const parsed = this.parseSource(sourceStr);
      if (parsed.type !== "local") continue;
      const filter = this.suppressedBundledFilter(source, parsed, provided);
      if (filter === undefined) continue;
      const metadata: PathMetadata = { source: sourceStr, scope: "user", origin: "package" };
      this.resolveLocalExtensionSource(
        parsed,
        accumulator,
        filter,
        metadata,
        this.getBaseDirForScope("user"),
        source,
      );
    }
  }

  /**
   * The resource filter for one bundled source with every extension a user or
   * project source already provides removed, or undefined when nothing remains.
   */
  private suppressedBundledFilter(
    source: PackageSource,
    parsed: LocalSource,
    provided: ReadonlySet<string>,
  ): PackageFilter | undefined {
    const resolvedDir = this.resolvePath(parsed.path);
    const entries =
      typeof source === "object" && source.extensions !== undefined
        ? source.extensions.filter(
            (entry) => !provided.has(extensionGateName(resolve(resolvedDir, entry))),
          )
        : bundledCoreEntries(resolvedDir).filter(
            (entry) =>
              existsSync(join(resolvedDir, entry)) &&
              !provided.has(extensionGateName(join(resolvedDir, entry))),
          );
    if (entries.length === 0) return undefined;
    return { extensions: entries };
  }

  private async authorizeMaterialization(
    request: MaterializationRequest,
    onMaterialization: InternalMaterializationHandler | undefined,
  ): Promise<boolean> {
    if (isOfflineModeEnabled() || onMaterialization === undefined) return false;

    const decision = await onMaterialization(request);
    if (decision === "skip") return false;
    if (!isRecord(decision) || typeof decision.action !== "string") return false;

    if (decision.action === "skip") {
      if (!hasExactKeys(decision, ["action"])) return false;
      return false;
    }
    if (decision.action === "error") {
      if (!Object.hasOwn(decision, "message")) {
        if (!hasExactKeys(decision, ["action"])) return false;
        throw new Error(`Missing source: ${request.source}`);
      }
      if (!hasExactKeys(decision, ["action", "message"]) || typeof decision.message !== "string")
        return false;
      throw new Error(decision.message);
    }
    if (decision.action !== "install" || !hasExactKeys(decision, ["action", "evidence"]))
      return false;
    return isExactMaterializationReceipt(decision.evidence, request);
  }

  private findAutoloadDeltaBase(
    pkg: PackageSource,
    scope: SourceScope,
    sources: Array<{ pkg: PackageSource; scope: SourceScope }>,
  ): { source: string; scope: SourceScope } | undefined {
    if (scope !== "project" || typeof pkg !== "object" || pkg.autoload !== false) return undefined;
    const identity = this.getPackageIdentity(pkg.source, scope);
    const userEntry = sources.find(
      (entry) =>
        entry.scope === "user" &&
        this.getPackageIdentity(this.getPackageSourceString(entry.pkg), "user") === identity,
    );
    return userEntry
      ? { source: this.getPackageSourceString(userEntry.pkg), scope: "user" }
      : undefined;
  }

  private resolveLocalExtensionSource(
    source: LocalSource,
    accumulator: ResourceAccumulator,
    filter: PackageFilter | undefined,
    metadata: PathMetadata,
    baseDir: string,
    pkg: PackageSource,
  ): void {
    const resolved = this.resolvePathFromBase(source.path, baseDir);
    if (!existsSync(resolved)) {
      return;
    }
    this.assertIndexedExtensionApiAgreement(resolved, pkg);

    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(resolved);
    } catch {
      return;
    }
    if (stats.isFile()) {
      metadata.baseDir = dirname(resolved);
      this.addResource(accumulator.extensions, resolved, metadata, true);
      return;
    }
    if (stats.isDirectory()) {
      metadata.baseDir = resolved;
      const resources = this.collectPackageResources(resolved, accumulator, filter, metadata);
      if (!resources) {
        this.addResource(accumulator.extensions, resolved, metadata, true);
      }
    }
  }

  private assertIndexedExtensionApiAgreement(packageRoot: string, pkg: PackageSource): void {
    if (typeof pkg === "string" || !Object.hasOwn(pkg, "extensionApi")) return;
    const indexedRange: unknown = pkg.extensionApi;
    if (typeof indexedRange !== "string" || !isValidExtensionApiRange(indexedRange)) {
      throw new Error(
        `${pkg.source} has an invalid persisted index extension api - reinstall it by index name`,
      );
    }

    let parsed: ReturnType<typeof parseSypiPackageManifest>;
    try {
      parsed = parseSypiPackageManifest(readFileSync(join(packageRoot, "package.json"), "utf-8"));
    } catch {
      throw new Error(
        `${pkg.source} has no readable extension manifest to compare with index ${indexedRange}`,
      );
    }
    if (parsed.status !== "valid" || parsed.manifest.kind !== "extension") {
      throw new Error(
        `${pkg.source} has no valid extension manifest to compare with index ${indexedRange}`,
      );
    }
    const declaredRange = parsed.manifest.extensionApi;
    if (declaredRange !== indexedRange) {
      throw new Error(
        `${pkg.source} declares extension api ${declaredRange} but the persisted index says ${indexedRange} - reinstall the package or update the index so they agree`,
      );
    }
  }

  private async installParsedSource(parsed: ParsedSource, scope: SourceScope): Promise<void> {
    if (parsed.type === "npm") {
      await this.installNpm(parsed, scope, scope === "temporary");
      return;
    }
    if (parsed.type === "git") {
      await this.installGit(parsed, scope);
      return;
    }
  }

  private getPackageSourceString(pkg: PackageSource): string {
    return typeof pkg === "string" ? pkg : pkg.source;
  }

  private getSourceMatchKeyForInput(source: string): string {
    const parsed = this.parseSource(source);
    if (parsed.type === "npm") {
      return `npm:${parsed.name}`;
    }
    if (parsed.type === "git") {
      return `git:${parsed.host}/${parsed.path}`;
    }
    return `local:${this.resolvePath(parsed.path)}`;
  }

  private getSourceMatchKeyForSettings(source: string, scope: SourceScope): string {
    const parsed = this.parseSource(source);
    if (parsed.type === "npm") {
      return `npm:${parsed.name}`;
    }
    if (parsed.type === "git") {
      return `git:${parsed.host}/${parsed.path}`;
    }
    const baseDir = this.getBaseDirForScope(scope);
    return `local:${this.resolvePathFromBase(parsed.path, baseDir)}`;
  }

  private buildNoMatchingPackageMessage(
    source: string,
    configuredPackages: PackageSource[],
  ): string {
    const suggestion = this.findSuggestedConfiguredSource(source, configuredPackages);
    if (!suggestion) {
      return `No matching package found for ${source}`;
    }
    return `No matching package found for ${source}. Did you mean ${suggestion}?`;
  }

  private findSuggestedConfiguredSource(
    source: string,
    configuredPackages: PackageSource[],
  ): string | undefined {
    const trimmedSource = source.trim();
    const suggestions = new Set<string>();

    for (const pkg of configuredPackages) {
      const sourceStr = this.getPackageSourceString(pkg);
      const parsed = this.parseSource(sourceStr);
      if (parsed.type === "npm") {
        if (trimmedSource === parsed.name || trimmedSource === parsed.spec) {
          suggestions.add(sourceStr);
        }
        continue;
      }
      if (parsed.type === "git") {
        const shorthand = `${parsed.host}/${parsed.path}`;
        const shorthandWithRef = parsed.ref ? `${shorthand}@${parsed.ref}` : undefined;
        if (
          trimmedSource === shorthand ||
          (shorthandWithRef && trimmedSource === shorthandWithRef)
        ) {
          suggestions.add(sourceStr);
        }
      }
    }

    return suggestions.values().next().value;
  }

  private packageSourcesMatch(
    existing: PackageSource,
    inputSource: string,
    scope: SourceScope,
  ): boolean {
    const left = this.getSourceMatchKeyForSettings(this.getPackageSourceString(existing), scope);
    const right = this.getSourceMatchKeyForInput(inputSource);
    return left === right;
  }

  private normalizePackageSourceForSettings(source: string, scope: SourceScope): string {
    const parsed = this.parseSource(source);
    if (parsed.type !== "local") {
      return source;
    }
    const baseDir = this.getBaseDirForScope(scope);
    const resolved = this.resolvePath(parsed.path);
    const rel = relative(baseDir, resolved);
    return rel || ".";
  }

  private parseSource(source: string): ParsedSource {
    if (source.startsWith("npm:")) {
      const spec = source.slice("npm:".length).trim();
      const { name, version } = this.parseNpmSpec(spec);
      const range = getNpmVersionRange(version);
      return {
        type: "npm",
        spec,
        name,
        ...(version === undefined ? {} : { version }),
        ...(range === undefined ? {} : { range }),
        pinned: isExactNpmVersion(version),
      };
    }

    if (isLocalPath(source)) {
      return { type: "local", path: source };
    }

    // Try parsing as git URL
    const gitParsed = parseGitUrl(source);
    if (gitParsed) {
      return gitParsed;
    }

    // An explicit git: spec the parser rejected (unsafe ref, traversal,
    // control characters) must not get a second life as a local install path.
    if (source.trim().startsWith("git:")) {
      throw new Error(`invalid git source: ${source}`);
    }

    return { type: "local", path: source };
  }

  private async installedNpmMatchesConfiguredVersion(
    source: NpmSource,
    installedPath: string,
  ): Promise<boolean> {
    const installedVersion = this.getInstalledNpmVersion(installedPath);
    if (!installedVersion) {
      return false;
    }
    return source.range ? satisfies(installedVersion, source.range) : true;
  }

  private async npmHasAvailableUpdate(source: NpmSource, installedPath: string): Promise<boolean> {
    if (isOfflineModeEnabled()) {
      return false;
    }

    const installedVersion = this.getInstalledNpmVersion(installedPath);
    if (!installedVersion) {
      return false;
    }

    try {
      const targetVersion = await this.getLatestNpmVersion(
        source.version ? source.spec : source.name,
        source.range,
      );
      return targetVersion !== installedVersion;
    } catch {
      return false;
    }
  }

  private getInstalledNpmVersion(installedPath: string): string | undefined {
    const packageJsonPath = join(installedPath, "package.json");
    if (!existsSync(packageJsonPath)) return undefined;
    try {
      const content = readFileSync(packageJsonPath, "utf-8");
      const pkg = JSON.parse(content) as { version?: string };
      return pkg.version;
    } catch {
      return undefined;
    }
  }

  private async getLatestNpmVersion(packageSpec: string, range?: string): Promise<string> {
    const npmCommand = this.getNpmCommand();
    const stdout = await this.runCommandCapture(
      npmCommand.command,
      [...npmCommand.args, "view", packageSpec, "version", "--json"],
      { cwd: this.cwd, timeoutMs: NETWORK_TIMEOUT_MS },
    );
    const raw = stdout.trim();
    if (!raw) throw new Error("Empty response from npm view");
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "string") {
      return parsed;
    }
    if (Array.isArray(parsed)) {
      const versions = parsed.filter(
        (value): value is string => typeof value === "string" && value.length > 0,
      );
      const latest = range ? maxSatisfying(versions, range) : [...versions].toSorted(rcompare)[0];
      if (latest) return latest;
    }
    throw new Error("Unexpected response from npm view");
  }

  private async gitHasAvailableUpdate(installedPath: string): Promise<boolean> {
    if (isOfflineModeEnabled()) {
      return false;
    }

    try {
      const localHead = await this.runCommandCapture("git", ["rev-parse", "HEAD"], {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      });
      const remoteHead = await this.getRemoteGitHead(installedPath);
      return localHead.trim() !== remoteHead.trim();
    } catch {
      return false;
    }
  }

  private async getRemoteGitHead(installedPath: string): Promise<string> {
    const upstreamRef = await this.getGitUpstreamRef(installedPath);
    if (upstreamRef) {
      const remoteHead = await this.runGitRemoteCommand(installedPath, [
        "ls-remote",
        "origin",
        upstreamRef,
      ]);
      const match = remoteHead.match(/^([0-9a-f]{40})\s+/m);
      if (match?.[1]) {
        return match[1];
      }
    }

    const remoteHead = await this.runGitRemoteCommand(installedPath, [
      "ls-remote",
      "origin",
      "HEAD",
    ]);
    const match = remoteHead.match(/^([0-9a-f]{40})\s+HEAD$/m);
    if (!match?.[1]) {
      throw new Error("Failed to determine remote HEAD");
    }
    return match[1];
  }

  private async getLocalGitUpdateTarget(
    installedPath: string,
  ): Promise<{ ref: string; head: string; fetchArgs: string[] }> {
    try {
      const upstream = await this.runCommandCapture(
        "git",
        ["rev-parse", "--abbrev-ref", "@{upstream}"],
        {
          cwd: installedPath,
          timeoutMs: NETWORK_TIMEOUT_MS,
        },
      );
      const trimmedUpstream = upstream.trim();
      if (!trimmedUpstream.startsWith("origin/")) {
        throw new Error(`Unsupported upstream remote: ${trimmedUpstream}`);
      }
      const branch = trimmedUpstream.slice("origin/".length);
      if (!branch) {
        throw new Error("Missing upstream branch name");
      }
      const head = await this.runCommandCapture("git", ["rev-parse", "@{upstream}"], {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      });
      return {
        ref: "@{upstream}",
        head,
        fetchArgs: [
          "fetch",
          "--prune",
          "--no-tags",
          "origin",
          `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
        ],
      };
    } catch {
      await this.runCommand("git", ["remote", "set-head", "origin", "-a"], {
        cwd: installedPath,
      }).catch(() => {});
      const head = await this.runCommandCapture("git", ["rev-parse", "origin/HEAD"], {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      });
      const originHeadRef = await this.runCommandCapture(
        "git",
        ["symbolic-ref", "refs/remotes/origin/HEAD"],
        {
          cwd: installedPath,
          timeoutMs: NETWORK_TIMEOUT_MS,
        },
      ).catch(() => "");
      const branch = originHeadRef.trim().replace(/^refs\/remotes\/origin\//, "");
      if (branch) {
        return {
          ref: "origin/HEAD",
          head,
          fetchArgs: [
            "fetch",
            "--prune",
            "--no-tags",
            "origin",
            `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
          ],
        };
      }
      return {
        ref: "origin/HEAD",
        head,
        fetchArgs: ["fetch", "--prune", "--no-tags", "origin", "+HEAD:refs/remotes/origin/HEAD"],
      };
    }
  }

  private async getGitUpstreamRef(installedPath: string): Promise<string | undefined> {
    try {
      const upstream = await this.runCommandCapture(
        "git",
        ["rev-parse", "--abbrev-ref", "@{upstream}"],
        {
          cwd: installedPath,
          timeoutMs: NETWORK_TIMEOUT_MS,
        },
      );
      const trimmed = upstream.trim();
      if (!trimmed.startsWith("origin/")) {
        return undefined;
      }
      const branch = trimmed.slice("origin/".length);
      return branch ? `refs/heads/${branch}` : undefined;
    } catch {
      return undefined;
    }
  }

  private runGitRemoteCommand(installedPath: string, args: string[]): Promise<string> {
    return this.runCommandCapture("git", args, {
      cwd: installedPath,
      timeoutMs: NETWORK_TIMEOUT_MS,
      env: {
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  }

  private async runWithConcurrency<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
    if (tasks.length === 0) {
      return [];
    }

    const results: T[] = Array.from({ length: tasks.length });
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(limit, tasks.length));

    const worker = async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= tasks.length) {
          return;
        }
        const task = tasks[index];
        if (task === undefined) continue;
        results[index] = await task();
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
  }

  /**
   * Get a unique identity for a package, ignoring version/ref.
   * Used to detect when the same package is in both global and project settings.
   * For git packages, uses normalized host/path to ensure SSH and HTTPS URLs
   * for the same repository are treated as identical.
   */
  private getPackageIdentity(source: string, scope?: SourceScope): string {
    const parsed = this.parseSource(source);
    if (parsed.type === "npm") {
      return `npm:${parsed.name}`;
    }
    if (parsed.type === "git") {
      // Use host/path for identity to normalize SSH and HTTPS
      return `git:${parsed.host}/${parsed.path}`;
    }
    if (scope) {
      const baseDir = this.getBaseDirForScope(scope);
      return `local:${this.resolvePathFromBase(parsed.path, baseDir)}`;
    }
    return `local:${this.resolvePath(parsed.path)}`;
  }

  /**
   * Dedupe packages: if same package identity appears in both global and project,
   * keep only the project one (project wins). A project entry with autoload=false
   * is a delta over the global entry, so both are kept (delta first).
   */
  private dedupePackages(
    packages: Array<{ pkg: PackageSource; scope: SourceScope }>,
  ): Array<{ pkg: PackageSource; scope: SourceScope }> {
    const result: Array<{ pkg: PackageSource; scope: SourceScope }> = [];
    const seen = new Map<string, number>();
    for (const entry of packages) {
      const identity = this.getPackageIdentity(this.getPackageSourceString(entry.pkg), entry.scope);
      const index = seen.get(identity);
      if (index === undefined) {
        seen.set(identity, result.length);
        result.push(entry);
        continue;
      }
      const existing = result[index];
      if (existing?.scope === "project" && entry.scope === "user") {
        if (typeof existing.pkg === "object" && existing.pkg.autoload === false) result.push(entry);
      } else if (entry.scope === "project") {
        result[index] = entry;
      }
    }
    return result;
  }

  private parseNpmSpec(spec: string): { name: string; version?: string } {
    const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
    if (!match) {
      return { name: spec };
    }
    const name = match[1] ?? spec;
    const version = match[2];
    return version === undefined ? { name } : { name, version };
  }

  private assertProjectTrustedForScope(scope: SourceScope): void {
    if (scope === "project" && !this.settingsManager.isProjectTrusted()) {
      throw new Error("Project is not trusted; refusing to access project package storage");
    }
  }

  private getNpmCommand(): { command: string; args: string[] } {
    const configuredCommand = this.settingsManager.getNpmCommand();
    if (!configuredCommand || configuredCommand.length === 0) {
      return { command: "npm", args: [] };
    }
    const [command, ...args] = configuredCommand;
    if (!command) {
      throw new Error("Invalid npmCommand: first array entry must be a non-empty command");
    }
    return { command, args };
  }

  private getPackageManagerName(): string {
    const npmCommand = this.getNpmCommand();
    const commandParts = [npmCommand.command, ...npmCommand.args];
    const separatorIndex = commandParts.lastIndexOf("--");
    const packageManagerCommand =
      separatorIndex >= 0 ? commandParts[separatorIndex + 1] : npmCommand.command;
    return packageManagerCommand
      ? basename(packageManagerCommand).replace(/\.(cmd|exe)$/i, "")
      : "";
  }

  private async runNpmCommand(args: string[], options?: { cwd?: string }): Promise<void> {
    const npmCommand = this.getNpmCommand();
    await this.runCommand(npmCommand.command, [...npmCommand.args, ...args], options);
  }

  private getGitDependencyInstallArgs(): string[] {
    const configuredCommand = this.settingsManager.getNpmCommand();
    if (configuredCommand && configuredCommand.length > 0) {
      return ["install"];
    }
    return ["install", "--omit=dev"];
  }

  private getNpmInstallArgs(specs: string[], installRoot: string): string[] {
    const packageManagerName = this.getPackageManagerName();
    // Extension packages run inside pi and resolve pi APIs through loader aliases/virtual modules.
    // Disable peer dependency resolution for managed installs (npm's --legacy-peer-deps, and
    // equivalent bun/pnpm settings) so package managers do not install or solve host-provided
    // @synthryn/sypi-* peers. Stale auto-installed pi peers can otherwise block updates.
    if (packageManagerName === "bun") {
      return ["install", ...specs, "--cwd", installRoot, "--omit=peer"];
    }
    if (packageManagerName === "pnpm") {
      return [
        "install",
        ...specs,
        "--prefix",
        installRoot,
        "--config.auto-install-peers=false",
        "--config.strict-peer-dependencies=false",
        "--config.strict-dep-builds=false",
      ];
    }
    return ["install", ...specs, "--prefix", installRoot, "--legacy-peer-deps"];
  }

  /**
   * Refuse a catalog-verified npm install up front when the configured
   * package manager cannot produce an integrity source. Only npm writes the
   * package-lock.json that {@link verifyInstalledNpmIntegrity} reads; bun and
   * pnpm write their own lockfile shapes, so the recorded sha512 could never
   * be checked and the install would always fail after the package manager
   * already ran — refuse before any command runs instead.
   */
  private assertVerifiableNpmIntegritySource(source: NpmSource): void {
    const entry = this.catalogEntryForSpec(`npm:${source.spec}`);
    if (entry === undefined || entry.source.kind !== "remote") return;
    if (entry.source.integrity === undefined) return;
    const packageManagerName = this.getPackageManagerName();
    if (packageManagerName !== "bun" && packageManagerName !== "pnpm") return;
    throw new Error(
      `integrity verification for npm:${source.spec} requires npm's package-lock.json and ` +
        `${packageManagerName} does not write one - refusing install (configure npm for catalog installs)`,
    );
  }

  private async installNpm(
    source: NpmSource,
    scope: SourceScope,
    temporary: boolean,
  ): Promise<void> {
    this.assertVerifiableNpmIntegritySource(source);
    const installRoot = this.getNpmInstallRoot(scope, temporary);
    this.assertManagedInstallPath(installRoot, scope, temporary);
    this.ensureNpmProject(installRoot);
    try {
      await this.runNpmCommand(this.getNpmInstallArgs([source.spec], installRoot));
    } catch (error) {
      // npm down or the package is missing from the registry: fall back to the
      // package's own git repository instead of failing the install outright.
      if (isOfflineModeEnabled()) throw error;
      const fallback = this.resolveNpmGitFallback(source, installRoot);
      if (fallback === undefined) throw error;
      this.emitProgress({
        type: "progress",
        action: "install",
        source: source.spec,
        message: `npm install failed; falling back to git ${fallback.repo}`,
      });
      await this.installGit(fallback, scope);
      return;
    }
    await this.verifyInstalledNpmIntegrity(source, installRoot, scope);
  }

  /**
   * The catalog entry whose source spec is exactly `spec`, or undefined when
   * the install is not catalog-managed (a plain source or an entry without a
   * matching pinned spec).
   */
  private catalogEntryForSpec(spec: string): IndexEntry | undefined {
    return readCatalog(this.cwd, this.settingsManager.isProjectTrusted()).extensions.find(
      (entry) => entry.source.kind === "remote" && entry.source.spec === spec,
    );
  }

  /**
   * The sha512 tarball integrity npm records for one installed package, from
   * the install root's package-lock.json (npm emits it transitively from the
   * registry metadata). Both lockfile v1 `dependencies` and v2/v3 `packages`
   * shapes are read; anything else returns undefined.
   */
  private readNpmLockfileIntegrity(installRoot: string, name: string): string | undefined {
    try {
      const lock = JSON.parse(readFileSync(join(installRoot, "package-lock.json"), "utf-8")) as {
        packages?: Record<string, { integrity?: unknown }>;
        dependencies?: Record<string, { integrity?: unknown }>;
      };
      const entry = lock.packages?.[`node_modules/${name}`];
      if (typeof entry?.integrity === "string") return entry.integrity;
      // npm keys the entry by a traversal path instead of node_modules/<name>
      // when the --prefix root reaches the lockfile through a symlinked parent
      // (macOS /tmp -> /private/tmp), so fall back to a suffix match. Only a
      // top-level copy qualifies: a key with more than one node_modules
      // segment is a nested dependency's copy, whose integrity must never
      // vouch for the install-root package.
      for (const [key, value] of Object.entries(lock.packages ?? {})) {
        if (
          key.endsWith(`node_modules/${name}`) &&
          key.split("node_modules/").length === 2 &&
          typeof value.integrity === "string"
        ) {
          return value.integrity;
        }
      }
      const dependency = lock.dependencies?.[name];
      if (typeof dependency?.integrity === "string") return dependency.integrity;
      return undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The catalog-comparable integrity of one installed npm package: the
   * sha512 of its decompressed tarball (the tar stream). The lockfile's own
   * hash covers the gzip wrapper, whose bytes are not stable across
   * platforms (zlib builds compress identically-ordered tar bytes
   * differently), so the catalog pins the tar stream instead — identical
   * wherever the artifact is packed or downloaded. The lockfile hash serves
   * as the tarball's address in npm's content-addressed cache and is
   * re-verified against the bytes before they are trusted.
   */
  private async readInstalledTarballTarSha512(
    installRoot: string,
    name: string,
  ): Promise<string | undefined> {
    const lockfileIntegrity = this.readNpmLockfileIntegrity(installRoot, name);
    const sri = lockfileIntegrity?.split(/\s+/u).find((part) => part.startsWith("sha512-"));
    if (sri === undefined) return undefined;
    const digest = sri.slice("sha512-".length);
    const hex = Buffer.from(digest, "base64").toString("hex");
    if (hex.length !== 128) return undefined;
    const npmCommand = this.getNpmCommand();
    let cacheDir: string;
    try {
      cacheDir = (
        await this.runCommandCapture(
          npmCommand.command,
          [...npmCommand.args, "config", "get", "cache"],
          { cwd: this.cwd, timeoutMs: NETWORK_TIMEOUT_MS },
        )
      ).trim();
    } catch {
      return undefined;
    }
    try {
      const archive = readFileSync(
        join(
          cacheDir,
          "_cacache",
          "content-v2",
          "sha512",
          hex.slice(0, 2),
          hex.slice(2, 4),
          hex.slice(4),
        ),
      );
      if (createHash("sha512").update(archive).digest("base64") !== digest) return undefined;
      const tar = gunzipSync(archive, { maxOutputLength: MAX_VERIFIED_TARBALL_BYTES });
      return `sha512-${createHash("sha512").update(tar).digest("base64")}`;
    } catch {
      return undefined;
    }
  }

  /**
   * Verify a catalog-managed npm install against the entry's recorded sha512
   * of the decompressed tarball. Fail-closed: a mismatch or an unobtainable
   * tarball refuses the install and drops the unverified copy, so a later
   * resolve re-fetches loudly instead of silently loading it. The check
   * reads only the local lockfile and npm's own cache, so it runs in
   * offline mode too.
   */
  private async verifyInstalledNpmIntegrity(
    source: NpmSource,
    installRoot: string,
    scope: SourceScope,
  ): Promise<void> {
    const entry = this.catalogEntryForSpec(`npm:${source.spec}`);
    if (entry === undefined || entry.source.kind !== "remote") return;
    const recorded = entry.source.integrity;
    if (recorded === undefined) return;
    const sha512 = await this.readInstalledTarballTarSha512(installRoot, source.name);
    const fetched: FetchedIntegrity = sha512 === undefined ? {} : { sha512 };
    if (verifyIntegrity(entry, fetched)) return;
    rmSync(this.getManagedNpmInstallPath(source, scope), { recursive: true, force: true });
    const actual = fetched.sha512;
    const detail =
      actual === undefined
        ? `no verifiable npm tarball for ${source.name} reachable through package-lock.json`
        : `installed tarball content ${actual} does not match catalog ${recorded}`;
    throw new Error(
      `integrity verification failed for npm:${source.spec}: ${detail} - refusing install`,
    );
  }

  /**
   * Verify a catalog-managed git checkout against the entry's recorded commit
   * sha. The ref is resolved locally after checkout; a mismatch refuses the
   * install (the caller drops the checkout). The check is a local rev-parse,
   * so it runs in offline mode too.
   */
  private async verifyInstalledGitIntegrity(source: GitSource, targetDir: string): Promise<void> {
    const spec = `git:${source.host}/${source.path}${source.ref === undefined ? "" : `@${source.ref}`}`;
    const entry = this.catalogEntryForSpec(spec);
    if (entry === undefined || entry.source.kind !== "remote") return;
    const recorded = entry.source.integrity;
    if (recorded === undefined) return;
    const head = await this.runCommandCapture("git", ["rev-parse", "HEAD"], {
      cwd: targetDir,
      timeoutMs: NETWORK_TIMEOUT_MS,
    });
    const commitSha = head.trim();
    if (verifyIntegrity(entry, { commitSha })) return;
    throw new Error(
      `integrity verification failed for ${spec}: checked out ${commitSha} does not match catalog ${recorded} - refusing install`,
    );
  }

  /**
   * A git source to fall back to when npm cannot install a package, or
   * undefined when none is known. An injected resolver wins (deterministic for
   * tests); otherwise the catalog entry's `repository` field answers first
   * (deterministic, no extra network), and the repository field of an
   * already-installed copy is the last resort.
   */
  private resolveNpmGitFallback(source: NpmSource, installRoot: string): GitSource | undefined {
    const injected = this.npmFallbackResolver?.(source);
    if (injected !== undefined) return injected;
    const catalogFallback = this.catalogRepositoryFallback(source);
    if (catalogFallback !== undefined) return catalogFallback;
    const packageJsonPath = join(installRoot, "node_modules", source.name, "package.json");
    if (!existsSync(packageJsonPath)) return undefined;
    try {
      const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as { repository?: unknown };
      const repoUrl =
        typeof pkg.repository === "string"
          ? pkg.repository
          : isRecord(pkg.repository) && typeof pkg.repository["url"] === "string"
            ? pkg.repository["url"]
            : undefined;
      if (repoUrl === undefined) return undefined;
      return parseGitUrl(repoUrl) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The catalog entry's repository as a git source, or undefined. Only a
   * pinned repository whose git spec the catalog itself records with
   * integrity may answer: anything else (today every official entry's
   * repository is the unpinned monorepo root) would clone a tree
   * {@link verifyInstalledGitIntegrity} cannot check, so the fallback
   * refuses instead.
   */
  private catalogRepositoryFallback(source: NpmSource): GitSource | undefined {
    const entry = this.catalogEntryForSpec(`npm:${source.spec}`);
    if (entry?.repository === undefined) return undefined;
    const parsed = parseGitUrl(entry.repository);
    if (parsed === null || parsed.ref === undefined) return undefined;
    const spec = `git:${parsed.host}/${parsed.path}@${parsed.ref}`;
    const gitEntry = this.catalogEntryForSpec(spec);
    if (gitEntry?.source.kind !== "remote" || gitEntry.source.integrity === undefined) {
      return undefined;
    }
    return parsed;
  }

  private async uninstallNpm(source: NpmSource, scope: SourceScope): Promise<void> {
    const installRoot = this.getNpmInstallRoot(scope, false);
    this.assertManagedInstallPath(installRoot, scope);
    this.assertManagedNpmDependencyPaths(installRoot);
    if (!existsSync(installRoot)) {
      return;
    }
    const packageManagerName = this.getPackageManagerName();
    if (packageManagerName === "bun") {
      await this.runNpmCommand(["uninstall", source.name, "--cwd", installRoot]);
      return;
    }
    const args = ["uninstall", source.name, "--prefix", installRoot];
    if (packageManagerName !== "pnpm") {
      args.push("--legacy-peer-deps");
    }
    await this.runNpmCommand(args);
  }

  private async installGit(source: GitSource, scope: SourceScope): Promise<void> {
    const targetDir = this.getGitInstallPath(source, scope);
    this.assertManagedInstallPath(targetDir, scope);
    if (existsSync(targetDir)) {
      await this.reconcileGitCheckout(source, targetDir);
      return;
    }
    const gitRoot = this.getGitInstallRoot(scope);
    if (gitRoot) {
      this.ensureGitIgnore(gitRoot);
    }
    mkdirSync(dirname(targetDir), { recursive: true });

    try {
      await this.runCommand("git", ["clone", source.repo, targetDir]);
      if (source.ref) {
        await this.runCommand("git", ["checkout", source.ref], { cwd: targetDir });
      }
      await this.verifyInstalledGitIntegrity(source, targetDir);
      await this.installGitDependencies(targetDir);
    } catch (error) {
      rmSync(targetDir, { recursive: true, force: true });
      this.pruneEmptyGitParents(targetDir, gitRoot);
      throw error;
    }
  }

  private async updateGit(source: GitSource, scope: SourceScope): Promise<void> {
    const targetDir = this.getGitInstallPath(source, scope);
    this.assertManagedInstallPath(targetDir, scope);
    if (!existsSync(targetDir)) {
      await this.installGit(source, scope);
      return;
    }
    await this.reconcileGitCheckout(source, targetDir);
  }

  /**
   * Reconcile an existing managed checkout to the source's target ref: fetch
   * and reset via {@link ensureGitRef}, verify the result against the catalog
   * BEFORE any dependency install can run lifecycle scripts, and only then
   * install dependencies when the head actually moved. A checkout that does
   * not match the catalog's recorded commit sha is not installable state:
   * drop it so a retry re-fetches instead of leaving an unverified clone
   * that a later resolve would load.
   */
  private async reconcileGitCheckout(source: GitSource, targetDir: string): Promise<void> {
    let moved: boolean;
    if (source.ref) {
      moved = await this.ensureGitRef(targetDir, ["fetch", "origin", source.ref], "FETCH_HEAD");
    } else {
      const target = await this.getLocalGitUpdateTarget(targetDir);
      moved = await this.ensureGitRef(targetDir, target.fetchArgs, target.ref);
    }
    try {
      await this.verifyInstalledGitIntegrity(source, targetDir);
    } catch (error) {
      rmSync(targetDir, { recursive: true, force: true });
      throw error;
    }
    if (moved) {
      await this.installGitDependencies(targetDir);
    }
  }

  /**
   * Reset a checkout to the fetched ref. Returns whether the head moved, so
   * the caller can skip the dependency install when nothing changed. Never
   * runs package-manager commands itself: the caller verifies integrity
   * first, keeping unverified trees' lifecycle scripts from executing.
   */
  private async ensureGitRef(
    targetDir: string,
    fetchArgs: string[],
    ref: string,
  ): Promise<boolean> {
    // Fetch only the ref we will reset to, avoiding unrelated branch/tag noise.
    await this.runCommand("git", fetchArgs, { cwd: targetDir });

    const localHead = await this.runCommandCapture("git", ["rev-parse", "HEAD"], {
      cwd: targetDir,
      timeoutMs: NETWORK_TIMEOUT_MS,
    });
    const commitRef = `${ref}^{commit}`;
    const targetHead = await this.runCommandCapture("git", ["rev-parse", commitRef], {
      cwd: targetDir,
      timeoutMs: NETWORK_TIMEOUT_MS,
    });
    if (localHead.trim() === targetHead.trim()) {
      return false;
    }

    await this.runCommand("git", ["reset", "--hard", commitRef], { cwd: targetDir });

    // Clean untracked files (extensions should be pristine)
    await this.runCommand("git", ["clean", "-fdx"], { cwd: targetDir });
    return true;
  }

  private async installGitDependencies(targetDir: string): Promise<void> {
    const packageJsonPath = join(targetDir, "package.json");
    if (!existsSync(packageJsonPath)) return;
    this.assertManagedGitDependencyPaths(targetDir);
    await this.runNpmCommand(this.getGitDependencyInstallArgs(), { cwd: targetDir });
  }

  private assertManagedGitDependencyPaths(targetDir: string): void {
    assertManagedPath(targetDir, join(targetDir, "package.json"));
    assertManagedPath(targetDir, join(targetDir, "node_modules"));
  }

  private async refreshTemporaryGitSource(
    source: GitSource,
    sourceStr: string,
    onMaterialization: InternalMaterializationHandler,
  ): Promise<void> {
    const request: MaterializationRequest = { source: sourceStr, reason: "refresh" };
    if (!(await this.authorizeMaterialization(request, onMaterialization))) return;
    try {
      await this.withProgress("pull", sourceStr, `Refreshing ${sourceStr}...`, async () => {
        await this.updateGit(source, "temporary");
      });
    } catch {
      // Keep cached temporary checkout if refresh fails.
    }
  }

  private async removeGit(source: GitSource, scope: SourceScope): Promise<void> {
    const targetDir = this.getGitInstallPath(source, scope);
    this.assertManagedInstallPath(targetDir, scope);
    if (!existsSync(targetDir)) return;
    rmSync(targetDir, { recursive: true, force: true });
    this.pruneEmptyGitParents(targetDir, this.getGitInstallRoot(scope));
  }

  private pruneEmptyGitParents(targetDir: string, installRoot: string | undefined): void {
    if (!installRoot) return;
    const resolvedRoot = resolve(installRoot);
    let current = dirname(targetDir);
    while (current.startsWith(resolvedRoot) && current !== resolvedRoot) {
      if (!existsSync(current)) {
        current = dirname(current);
        continue;
      }
      const entries = readdirSync(current);
      if (entries.length > 0) {
        break;
      }
      try {
        rmSync(current, { recursive: true, force: true });
      } catch {
        break;
      }
      current = dirname(current);
    }
  }

  private ensureNpmProject(installRoot: string): void {
    this.assertManagedNpmDependencyPaths(installRoot);
    const packageJsonPath = join(installRoot, "package.json");
    if (!existsSync(installRoot)) {
      mkdirSync(installRoot, { recursive: true });
    }
    markPathIgnoredByCloudSync(installRoot);
    this.ensureGitIgnore(installRoot);
    if (!existsSync(packageJsonPath)) {
      const pkgJson = { name: "sypi-extensions", private: true };
      writeFileSync(packageJsonPath, JSON.stringify(pkgJson, null, 2), "utf-8");
    }
  }

  private assertManagedNpmDependencyPaths(installRoot: string): void {
    assertManagedPath(installRoot, join(installRoot, "package.json"));
    assertManagedPath(installRoot, join(installRoot, "node_modules"));
  }

  private ensureGitIgnore(dir: string): void {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const ignorePath = join(dir, ".gitignore");
    if (!existsSync(ignorePath)) {
      writeFileSync(ignorePath, "*\n!.gitignore\n", "utf-8");
    }
  }

  private getNpmInstallRoot(scope: SourceScope, temporary: boolean): string {
    if (temporary) {
      return this.getTemporaryDir("npm");
    }
    if (scope === "project") {
      this.assertProjectTrustedForScope(scope);
      return join(this.cwd, CONFIG_DIR_NAME, "npm");
    }
    return join(this.agentDir, "npm");
  }

  private assertManagedInstallPath(path: string, scope: SourceScope, temporary = false): void {
    const root = temporary
      ? getExtensionTempFolder(this.agentDir)
      : scope === "project"
        ? join(this.cwd, CONFIG_DIR_NAME)
        : this.agentDir;
    assertManagedPath(root, path);
  }

  private getManagedNpmInstallPath(source: NpmSource, scope: SourceScope): string {
    if (scope === "temporary") {
      return join(this.getTemporaryDir("npm"), "node_modules", source.name);
    }
    if (scope === "project") {
      this.assertProjectTrustedForScope(scope);
      return join(this.cwd, CONFIG_DIR_NAME, "npm", "node_modules", source.name);
    }
    return join(this.agentDir, "npm", "node_modules", source.name);
  }

  private getNpmInstallPath(source: NpmSource, scope: SourceScope): string {
    return this.getManagedNpmInstallPath(source, scope);
  }

  private getGitInstallPath(source: GitSource, scope: SourceScope): string {
    if (scope === "temporary") {
      return this.getTemporaryDir(`git-${source.host}`, source.path);
    }
    const installRoot = this.getGitInstallRoot(scope);
    if (!installRoot) {
      throw new Error("Missing git install root");
    }
    return this.resolveManagedPath(installRoot, source.host, source.path);
  }

  private getGitInstallRoot(scope: SourceScope): string | undefined {
    if (scope === "temporary") {
      return undefined;
    }
    if (scope === "project") {
      this.assertProjectTrustedForScope(scope);
      return join(this.cwd, CONFIG_DIR_NAME, "git");
    }
    return join(this.agentDir, "git");
  }

  private getTemporaryDir(prefix: string, suffix?: string): string {
    const root = this.resolveManagedPath(getExtensionTempFolder(this.agentDir), prefix);
    const hash = createHash("sha256")
      .update(`${prefix}-${suffix ?? ""}`)
      .digest("hex")
      .slice(0, 8);
    return this.resolveManagedPath(root, hash, suffix ?? "");
  }

  private resolveManagedPath(root: string, ...parts: string[]): string {
    const resolvedRoot = resolve(root);
    const resolvedPath = resolve(resolvedRoot, ...parts);
    if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
      throw new Error(`Refusing to use path outside package install root: ${resolvedPath}`);
    }
    return resolvedPath;
  }

  private getBaseDirForScope(scope: SourceScope): string {
    if (scope === "project") {
      this.assertProjectTrustedForScope(scope);
      return join(this.cwd, CONFIG_DIR_NAME);
    }
    if (scope === "user") {
      return this.agentDir;
    }
    return this.cwd;
  }

  private resolvePath(input: string): string {
    return resolvePath(input, this.cwd, { homeDir: getHomeDir(), trim: true });
  }

  private resolvePathFromBase(input: string, baseDir: string): string {
    return resolvePath(input, baseDir, { homeDir: getHomeDir(), trim: true });
  }

  private collectPackageResources(
    packageRoot: string,
    accumulator: ResourceAccumulator,
    filter: PackageFilter | undefined,
    metadata: PathMetadata,
  ): boolean {
    const manifest = this.readSypiManifest(packageRoot);
    if (manifest?.kind === "extension") {
      this.assertManifestEntriesOwned(packageRoot, manifest);
      for (const declaration of manifest.providerAuth ?? []) {
        const path = resolve(packageRoot, declaration.entry);
        if (!existsSync(path) || accumulator.providerAuth.has(path)) continue;
        accumulator.providerAuth.set(path, {
          metadata,
          enabled: true,
          provider: declaration.provider,
          name: declaration.name,
          modes: Object.freeze([...declaration.modes]),
        });
      }
    }
    if (filter) {
      for (const resourceType of RESOURCE_TYPES) {
        const patterns = filter[resourceType];
        const target = this.getTargetMap(accumulator, resourceType);
        if (filter.autoload === false) {
          this.applyPackageDeltaFilter(packageRoot, patterns ?? [], resourceType, target, metadata);
        } else if (patterns !== undefined) {
          this.applyPackageFilter(packageRoot, patterns, resourceType, target, metadata);
        } else {
          this.collectDefaultResources(packageRoot, resourceType, target, metadata);
        }
      }
      return true;
    }

    if (manifest) {
      for (const resourceType of RESOURCE_TYPES) {
        const entries = manifestEntries(manifest, resourceType);
        this.addManifestEntries(
          entries,
          packageRoot,
          resourceType,
          this.getTargetMap(accumulator, resourceType),
          metadata,
        );
      }
      return true;
    }

    let hasAnyDir = false;
    for (const resourceType of RESOURCE_TYPES) {
      const dir = join(packageRoot, resourceType);
      if (existsSync(dir)) {
        // Collect all files from the directory (all enabled by default)
        const files = collectResourceFiles(dir, resourceType);
        for (const f of files) {
          this.addResource(this.getTargetMap(accumulator, resourceType), f, metadata, true);
        }
        hasAnyDir = true;
      }
    }
    return hasAnyDir;
  }

  private collectDefaultResources(
    packageRoot: string,
    resourceType: ResourceType,
    target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
    metadata: PathMetadata,
  ): void {
    const manifest = this.readSypiManifest(packageRoot);
    const entries = manifest === null ? undefined : manifestEntries(manifest, resourceType);
    if (entries) {
      this.addManifestEntries(entries, packageRoot, resourceType, target, metadata);
      return;
    }
    const dir = join(packageRoot, resourceType);
    if (existsSync(dir)) {
      // Collect all files from the directory (all enabled by default)
      const files = collectResourceFiles(dir, resourceType);
      for (const f of files) {
        this.addResource(target, f, metadata, true);
      }
    }
  }

  private applyPackageFilter(
    packageRoot: string,
    userPatterns: string[],
    resourceType: ResourceType,
    target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
    metadata: PathMetadata,
  ): void {
    const { allFiles } = this.collectManifestFiles(packageRoot, resourceType);

    if (userPatterns.length === 0) {
      // Empty array explicitly disables all resources of this type
      for (const f of allFiles) {
        this.addResource(target, f, metadata, false);
      }
      return;
    }

    // Apply user patterns
    const enabledByUser = applyPatterns(allFiles, userPatterns, packageRoot);

    for (const f of allFiles) {
      const enabled = enabledByUser.has(f);
      this.addResource(target, f, metadata, enabled);
    }
  }

  private applyPackageDeltaFilter(
    packageRoot: string,
    userPatterns: string[],
    resourceType: ResourceType,
    target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
    metadata: PathMetadata,
  ): void {
    if (userPatterns.length === 0) {
      return;
    }

    const { allFiles } = this.collectManifestFiles(packageRoot, resourceType);
    const enabledByUser = applyAutoloadDisabledPatterns(allFiles, userPatterns, packageRoot);
    for (const [filePath, enabled] of enabledByUser) {
      this.addResource(target, filePath, metadata, enabled);
    }
  }

  /**
   * Collect all files from a package for a resource type, applying manifest patterns.
   * Returns { allFiles, enabledByManifest } where enabledByManifest is the set of files
   * that pass the manifest's own patterns.
   */
  private collectManifestFiles(
    packageRoot: string,
    resourceType: ResourceType,
  ): { allFiles: string[]; enabledByManifest: Set<string> } {
    const manifest = this.readSypiManifest(packageRoot);
    const entries = manifest === null ? undefined : manifestEntries(manifest, resourceType);
    if (entries && entries.length > 0) {
      const allFiles = this.collectFilesFromManifestEntries(entries, packageRoot, resourceType);
      const manifestPatterns = entries.filter(isOverridePattern);
      const enabledByManifest =
        manifestPatterns.length > 0
          ? applyPatterns(allFiles, manifestPatterns, packageRoot)
          : new Set(allFiles);
      return { allFiles: Array.from(enabledByManifest), enabledByManifest };
    }

    const conventionDir = join(packageRoot, resourceType);
    if (!existsSync(conventionDir)) {
      return { allFiles: [], enabledByManifest: new Set() };
    }
    const allFiles = collectResourceFiles(conventionDir, resourceType);
    return { allFiles, enabledByManifest: new Set(allFiles) };
  }

  private readSypiManifest(packageRoot: string): SypiPackageManifest | null {
    const packageJsonPath = join(packageRoot, "package.json");
    if (!existsSync(packageJsonPath)) {
      return null;
    }

    try {
      const parsed = parseSypiPackageManifest(readFileSync(packageJsonPath, "utf-8"));
      return parsed.status === "valid" ? parsed.manifest : null;
    } catch {
      return null;
    }
  }

  private addManifestEntries(
    entries: string[] | undefined,
    root: string,
    resourceType: ResourceType,
    target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
    metadata: PathMetadata,
  ): void {
    if (!entries) return;

    const allFiles = this.collectFilesFromManifestEntries(entries, root, resourceType);
    const patterns = entries.filter(isOverridePattern);
    const enabledPaths = applyPatterns(allFiles, patterns, root);

    for (const f of allFiles) {
      if (enabledPaths.has(f)) {
        this.addResource(target, f, metadata, true);
      }
    }
  }

  private collectFilesFromManifestEntries(
    entries: string[],
    root: string,
    resourceType: ResourceType,
  ): string[] {
    const sourceEntries = entries.filter((entry) => !isOverridePattern(entry));
    const resolved = sourceEntries.flatMap((entry) => {
      if (!hasGlobPattern(entry)) {
        return [resolve(root, entry)];
      }

      return globSync(entry, {
        cwd: root,
        absolute: true,
        dot: false,
        nodir: false,
      }).map((match) => resolve(match));
    });
    return this.collectFilesFromPaths(resolved, resourceType);
  }

  private resolveLocalEntries(
    entries: string[],
    resourceType: ResourceType,
    target: Map<string, { metadata: PathMetadata; enabled: boolean }>,
    metadata: PathMetadata,
    baseDir: string,
  ): void {
    if (entries.length === 0) return;

    // Collect all files from plain entries (non-pattern entries)
    const { plain, patterns } = splitPatterns(entries);
    const resolvedPlain = plain.map((p) => this.resolvePathFromBase(p, baseDir));
    const allFiles = this.collectFilesFromPaths(resolvedPlain, resourceType);

    // Determine which files are enabled based on patterns
    const enabledPaths = applyPatterns(allFiles, patterns, baseDir);

    // Add all files with their enabled state
    for (const f of allFiles) {
      this.addResource(target, f, metadata, enabledPaths.has(f));
    }
  }

  private addAutoDiscoveredResources(
    accumulator: ResourceAccumulator,
    globalSettings: ReturnType<SettingsManager["getGlobalSettings"]>,
    projectSettings: ReturnType<SettingsManager["getProjectSettings"]>,
    globalBaseDir: string,
    projectBaseDir: string,
  ): void {
    const userMetadata: PathMetadata = {
      source: "auto",
      scope: "user",
      origin: "top-level",
      baseDir: globalBaseDir,
    };
    const projectMetadata: PathMetadata = {
      source: "auto",
      scope: "project",
      origin: "top-level",
      baseDir: projectBaseDir,
    };

    const userOverrides = {
      skills: (globalSettings.skills ?? []) as string[],
      prompts: (globalSettings.prompts ?? []) as string[],
      themes: (globalSettings.themes ?? []) as string[],
    };
    const projectOverrides = {
      skills: (projectSettings.skills ?? []) as string[],
      prompts: (projectSettings.prompts ?? []) as string[],
      themes: (projectSettings.themes ?? []) as string[],
    };

    const userDirs = {
      skills: join(globalBaseDir, "skills"),
      prompts: join(globalBaseDir, "prompts"),
      themes: join(globalBaseDir, "themes"),
    };
    const projectDirs = {
      skills: join(projectBaseDir, "skills"),
      prompts: join(projectBaseDir, "prompts"),
      themes: join(projectBaseDir, "themes"),
    };
    const userAgentsSkillsDir = join(getHomeDir(), ".agents", "skills");
    const projectTrusted = this.settingsManager.isProjectTrusted();
    const projectAgentsSkillDirs = projectTrusted
      ? collectAncestorAgentsSkillDirs(this.cwd).filter(
          (dir) => resolve(dir) !== resolve(userAgentsSkillsDir),
        )
      : [];

    const addResources = (
      resourceType: ResourceType,
      paths: string[],
      metadata: PathMetadata,
      overrides: string[],
      baseDir: string,
    ) => {
      const target = this.getTargetMap(accumulator, resourceType);
      for (const path of paths) {
        const enabled = isEnabledByOverrides(path, overrides, baseDir);
        this.addResource(target, path, metadata, enabled);
      }
    };

    if (projectTrusted) {
      // Project skills from .sypi/
      addResources(
        "skills",
        collectAutoSkillEntries(projectDirs.skills, "pi"),
        projectMetadata,
        projectOverrides.skills,
        projectBaseDir,
      );
    }

    // Project skills from .agents/ (each with its own baseDir)
    for (const agentsSkillsDir of projectAgentsSkillDirs) {
      const agentsBaseDir = dirname(agentsSkillsDir); // the .agents directory
      const agentsMetadata: PathMetadata = {
        ...projectMetadata,
        baseDir: agentsBaseDir,
      };
      addResources(
        "skills",
        collectAutoSkillEntries(agentsSkillsDir, "agents"),
        agentsMetadata,
        projectOverrides.skills,
        agentsBaseDir,
      );
    }

    if (projectTrusted) {
      addResources(
        "prompts",
        collectAutoPromptEntries(projectDirs.prompts),
        projectMetadata,
        projectOverrides.prompts,
        projectBaseDir,
      );
      addResources(
        "themes",
        collectAutoThemeEntries(projectDirs.themes),
        projectMetadata,
        projectOverrides.themes,
        projectBaseDir,
      );
    }

    // User skills from the product state directory.
    addResources(
      "skills",
      collectAutoSkillEntries(userDirs.skills, "pi"),
      userMetadata,
      userOverrides.skills,
      globalBaseDir,
    );

    // User skills from ~/.agents/ (with its own baseDir)
    const userAgentsBaseDir = dirname(userAgentsSkillsDir);
    const userAgentsMetadata: PathMetadata = {
      ...userMetadata,
      baseDir: userAgentsBaseDir,
    };
    addResources(
      "skills",
      collectAutoSkillEntries(userAgentsSkillsDir, "agents"),
      userAgentsMetadata,
      userOverrides.skills,
      userAgentsBaseDir,
    );

    addResources(
      "prompts",
      collectAutoPromptEntries(userDirs.prompts),
      userMetadata,
      userOverrides.prompts,
      globalBaseDir,
    );
    addResources(
      "themes",
      collectAutoThemeEntries(userDirs.themes),
      userMetadata,
      userOverrides.themes,
      globalBaseDir,
    );
  }

  private collectFilesFromPaths(paths: string[], resourceType: ResourceType): string[] {
    const files: string[] = [];
    for (const p of paths) {
      if (!existsSync(p)) continue;

      try {
        const stats = statSync(p);
        if (stats.isFile()) {
          files.push(p);
        } else if (stats.isDirectory()) {
          files.push(...collectResourceFiles(p, resourceType));
        }
      } catch {
        // Ignore errors
      }
    }
    return files;
  }

  private getTargetMap(
    accumulator: ResourceAccumulator,
    resourceType: ResourceType,
  ): Map<string, { metadata: PathMetadata; enabled: boolean }> {
    switch (resourceType) {
      case "extensions":
        return accumulator.extensions;
      case "skills":
        return accumulator.skills;
      case "prompts":
        return accumulator.prompts;
      case "themes":
        return accumulator.themes;
      default:
        throw new Error(`Unknown resource type: ${String(resourceType)}`);
    }
  }

  private addResource(
    map: Map<string, { metadata: PathMetadata; enabled: boolean }>,
    path: string,
    metadata: PathMetadata,
    enabled: boolean,
  ): void {
    if (!path) return;
    if (!map.has(path)) {
      map.set(path, { metadata, enabled });
    }
  }

  private createAccumulator(): ResourceAccumulator {
    return {
      extensions: new Map(),
      skills: new Map(),
      prompts: new Map(),
      themes: new Map(),
      providerAuth: new Map(),
    };
  }

  private toResolvedPaths(accumulator: ResourceAccumulator): ResolvedPaths {
    // One profile read for the whole resolve; extensions the active profile
    // disables are filtered out here, before any module is imported.
    const profileGate = readExtensionGate({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });

    const mapToResolved = (
      entries: Map<string, { metadata: PathMetadata; enabled: boolean }>,
      gate?: (path: string) => boolean,
    ): ResolvedResource[] => {
      const resolved = Array.from(entries.entries()).map(([path, { metadata, enabled }]) => ({
        path,
        enabled: enabled && (gate === undefined || gate(path)),
        metadata,
      }));
      resolved.sort(
        (a, b) => resourcePrecedenceRank(a.metadata) - resourcePrecedenceRank(b.metadata),
      );

      const seen = new Set<string>();
      return resolved.filter((entry) => {
        const canonicalPath = canonicalizePath(entry.path);
        if (seen.has(canonicalPath)) return false;
        seen.add(canonicalPath);
        return true;
      });
    };

    return {
      extensions: mapToResolved(accumulator.extensions, (path) => profileGate.allows(path)),
      skills: mapToResolved(accumulator.skills),
      prompts: mapToResolved(accumulator.prompts),
      themes: mapToResolved(accumulator.themes),
      providerAuth: [...accumulator.providerAuth.entries()]
        .map(([path, declaration]) => ({
          path,
          enabled: declaration.enabled && profileGate.allows(path),
          metadata: declaration.metadata,
          provider: declaration.provider,
          name: declaration.name,
          modes: declaration.modes,
        }))
        .toSorted(
          (a, b) =>
            resourcePrecedenceRank(a.metadata) - resourcePrecedenceRank(b.metadata) ||
            a.provider.localeCompare(b.provider),
        ),
    };
  }

  private spawnCommand(command: string, args: string[], options?: { cwd?: string }): ChildProcess {
    const env = getEnv();
    return spawnProcess(command, args, {
      cwd: options?.cwd,
      stdio: isStdoutTakenOver() ? ["ignore", 2, 2] : "inherit",
      env,
    });
  }

  private spawnCaptureCommand(
    command: string,
    args: string[],
    options?: { cwd?: string; env?: Record<string, string> },
  ): ChildProcessByStdio<null, Readable, Readable> {
    const baseEnv = getEnv();
    const env = options?.env ? { ...baseEnv, ...options.env } : baseEnv;
    return spawnProcess(command, args, {
      cwd: options?.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
  }

  private runCommandCapture(
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
  ): Promise<string> {
    return new Promise((resolvePromise, reject) => {
      const child = this.spawnCaptureCommand(command, args, options);
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timeout =
        typeof options?.timeoutMs === "number"
          ? setTimeout(() => {
              timedOut = true;
              child.kill();
            }, options.timeoutMs)
          : undefined;

      child.stdout?.on("data", (data) => {
        stdout += data.toString();
      });
      child.stderr?.on("data", (data) => {
        stderr += data.toString();
      });
      child.once("error", (error) => {
        if (timeout) clearTimeout(timeout);
        reject(error);
      });
      child.once("close", (code, signal) => {
        if (timeout) clearTimeout(timeout);
        if (timedOut) {
          reject(new Error(`${command} ${args.join(" ")} timed out after ${options?.timeoutMs}ms`));
          return;
        }
        if (code === 0) {
          resolvePromise(stdout.trim());
          return;
        }
        const exitStatus = code === null ? `signal ${signal ?? "unknown"}` : `code ${code}`;
        reject(
          new Error(`${command} ${args.join(" ")} failed with ${exitStatus}: ${stderr || stdout}`),
        );
      });
    });
  }

  private runCommand(command: string, args: string[], options?: { cwd?: string }): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      const child = this.spawnCommand(command, args, options);
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) {
          resolvePromise();
        } else {
          reject(new Error(`${command} ${args.join(" ")} failed with code ${code}`));
        }
      });
    });
  }
}

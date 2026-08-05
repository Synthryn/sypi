import type { ChildProcess, ChildProcessByStdio } from "node:child_process";
import type { ProviderAuthPackageMode } from "@synthryn/sypi-ai";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";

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

import { dirname, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { globSync } from "glob";
import { valid, validRange } from "semver";
import { CONFIG_DIR_NAME } from "../config.ts";
import { isValidExtensionApiRange } from "../extension-api.ts";
import { spawnProcess } from "../utils/child-process.ts";
import { type GitSource, parseGitUrl } from "../utils/git.ts";
import { canonicalizePath, isLocalPath, resolvePath } from "../utils/paths.ts";
import { isStdoutTakenOver } from "./output-guard.ts";
import { extensionApiRefusal } from "./extension-api-gate.ts";
import {
  parseSypiPackageManifest,
  type SypiExtensionManifest,
  type SypiPackageManifest,
} from "./package-manifest.ts";
import { extensionGateName, readExtensionGate } from "./profile.ts";
import type { PackageSource, SettingsManager } from "./settings-manager.ts";
import { bundledCoreEntries } from "./bundled-extensions.ts";
import {
  assertProjectTrustedForScope,
  getBaseDirForScope,
  isOfflineModeEnabled,
  isRecord,
  type InstalledSourceScope,
  type LocalSource,
  type NpmSource,
  type PackageInstallHost,
  type ParsedSource,
  type ProgressCallback,
  type ProgressEvent,
  type SourceScope,
} from "./package-install-context.ts";
import {
  getGitInstallPath,
  getLocalGitUpdateTarget,
  gitHasAvailableUpdate,
  installGit,
  removeGit,
  updateGit,
} from "./package-install-git.ts";
import {
  ensureNpmProject,
  getInstalledNpmVersion,
  getLatestNpmVersion,
  getManagedNpmInstallPath,
  getNpmInstallArgs,
  getNpmInstallPath,
  getNpmInstallRoot,
  installedNpmMatchesConfiguredVersion,
  installNpm,
  npmHasAvailableUpdate,
  resolveNpmGitFallback,
  runNpmCommand,
  uninstallNpm,
} from "./package-install-npm.ts";
import {
  applyAutoloadDisabledPatterns,
  applyPatterns,
  collectAncestorAgentsSkillDirs,
  collectAutoPromptEntries,
  collectAutoSkillEntries,
  collectAutoThemeEntries,
  collectResourceFiles,
  getHomeDir,
  hasGlobPattern,
  isEnabledByOverrides,
  isOverridePattern,
  manifestEntries,
  RESOURCE_TYPES,
  splitPatterns,
  type PackageFilter,
  type ResourceType,
} from "./package-resources.ts";

const UPDATE_CHECK_CONCURRENCY = 4;
const GIT_UPDATE_CONCURRENCY = 4;

export {
  bundledCorePackageSource,
  defaultCorePackages,
  resolveBundledCoreDir,
  resolveBundledCorePackageSources,
} from "./bundled-extensions.ts";
export { getExtensionTempFolder } from "./package-resources.ts";
export type { ProgressCallback, ProgressEvent } from "./package-install-context.ts";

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
   * catalog entry's or installed copy's `repository` field is used, gated on
   * a pinned git spec the catalog records with integrity.
   */
  npmFallbackResolver?: (source: NpmSource) => GitSource | undefined;
}

type LegacySkipHandler = () => Promise<"skip">;
type InternalMaterializationHandler = (
  request: MaterializationRequest,
) => Promise<MaterializationDecision | "skip">;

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

export class DefaultPackageManager implements PackageManager {
  private cwd: string;
  private agentDir: string;
  private settingsManager: SettingsManager;
  private progressCallback: ProgressCallback | undefined;
  private bundledCoreSources: PackageSource[];
  private npmFallbackResolver: ((source: NpmSource) => GitSource | undefined) | undefined;
  /**
   * What the npm and git installers are given. Process execution and git installation forward to
   * this instance's own methods rather than being called directly, so an installer's command runs
   * through the same method the manager and its callers see.
   */
  private installHost: PackageInstallHost;

  constructor(options: PackageManagerOptions) {
    this.cwd = resolvePath(options.cwd);
    this.agentDir = resolvePath(options.agentDir);
    this.settingsManager = options.settingsManager;
    this.bundledCoreSources = options.bundledCoreSources ?? [];
    this.npmFallbackResolver = options.npmFallbackResolver;
    this.installHost = {
      cwd: this.cwd,
      agentDir: this.agentDir,
      settingsManager: this.settingsManager,
      npmFallbackResolver: this.npmFallbackResolver,
      emitProgress: (event) => this.emitProgress(event),
      // Forwarded with the arguments they were given, not with an explicit trailing `undefined`:
      // an installer that omits the options argument must reach the spawn layer having omitted it.
      runCommand: (...args) => this.runCommand(...args),
      runCommandCapture: (...args) => this.runCommandCapture(...args),
      installGit: (...args) => this.installGit(...args),
      getLocalGitUpdateTarget: (...args) => this.getLocalGitUpdateTarget(...args),
    };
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
    assertProjectTrustedForScope(this.installHost, scope);
    await this.withProgress("install", source, `Installing ${source}...`, async () => {
      if (parsed.type === "npm") {
        await installNpm(this.installHost, parsed, scope, false);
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
    assertProjectTrustedForScope(this.installHost, scope);
    await this.withProgress("remove", source, `Removing ${source}...`, async () => {
      if (parsed.type === "npm") {
        await uninstallNpm(this.installHost, parsed, scope);
        return;
      }
      if (parsed.type === "git") {
        await removeGit(this.installHost, parsed, scope);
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
    const installedPath = getManagedNpmInstallPath(this.installHost, source, scope);
    const installedVersion = existsSync(installedPath)
      ? getInstalledNpmVersion(installedPath)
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
    const installRoot = getNpmInstallRoot(this.installHost, scope, false);
    ensureNpmProject(installRoot);
    await runNpmCommand(this.installHost, getNpmInstallArgs(this.installHost, specs, installRoot));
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
          const hasUpdate = await npmHasAvailableUpdate(this.installHost, parsed, installedPath);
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
          !(await installedNpmMatchesConfiguredVersion(parsed, installedPath));
        if (needsInstall) {
          const installed = await installMissing(
            existsSync(installedPath) ? "version-mismatch" : "missing",
          );
          if (!installed) continue;
          installedPath = this.getNpmInstallPath(parsed, resolvedScope);
          // npm failed and the git fallback installed the package instead.
          if (!existsSync(installedPath)) {
            const fallback = resolveNpmGitFallback(
              this.installHost,
              parsed,
              getNpmInstallRoot(this.installHost, resolvedScope, false),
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
      await installNpm(this.installHost, parsed, scope, scope === "temporary");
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

    // Only non-local-looking specs (git:, github:, http(s):, ssh:) reach this
    // point, so a spec the parser rejected (unsupported shorthand, unsafe ref,
    // traversal, control characters) must not get a second life as a local
    // install path.
    throw new Error(`invalid git source: ${source}`);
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

  // The installers themselves live in package-install-npm.ts and package-install-git.ts. The
  // methods below stay because they are the entry points the rest of this class and its callers
  // reach installation through: keeping them dispatched on the instance means one call site
  // (and one substitution in a test) still governs what actually runs.

  private getNpmInstallPath(source: NpmSource, scope: SourceScope): string {
    return getNpmInstallPath(this.installHost, source, scope);
  }

  private getGitInstallPath(source: GitSource, scope: SourceScope): string {
    return getGitInstallPath(this.installHost, source, scope);
  }

  private getBaseDirForScope(scope: SourceScope): string {
    return getBaseDirForScope(this.installHost, scope);
  }

  private installGit(source: GitSource, scope: SourceScope): Promise<void> {
    return installGit(this.installHost, source, scope);
  }

  private updateGit(source: GitSource, scope: SourceScope): Promise<void> {
    return updateGit(this.installHost, source, scope);
  }

  private getLatestNpmVersion(packageSpec: string, range?: string): Promise<string> {
    return getLatestNpmVersion(this.installHost, packageSpec, range);
  }

  private gitHasAvailableUpdate(installedPath: string): Promise<boolean> {
    return gitHasAvailableUpdate(this.installHost, installedPath);
  }

  private getLocalGitUpdateTarget(
    installedPath: string,
  ): Promise<{ ref: string; head: string; fetchArgs: string[] }> {
    return getLocalGitUpdateTarget(this.installHost, installedPath);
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
      let killTimeout: NodeJS.Timeout | undefined;
      const timeout =
        typeof options?.timeoutMs === "number"
          ? setTimeout(() => {
              timedOut = true;
              child.kill();
              // SIGTERM can be ignored and this promise only settles on close,
              // so escalate to SIGKILL after a grace period (as core/exec.ts does).
              killTimeout = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                  child.kill("SIGKILL");
                }
              }, 5000);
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
        if (killTimeout) clearTimeout(killTimeout);
        reject(error);
      });
      child.once("close", (code, signal) => {
        if (timeout) clearTimeout(timeout);
        if (killTimeout) clearTimeout(killTimeout);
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

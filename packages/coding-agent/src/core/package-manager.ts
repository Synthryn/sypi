import type { ChildProcessByStdio } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { globSync } from "glob";
import { valid, validRange } from "semver";
import { CONFIG_DIR_NAME } from "../config.ts";
import { isValidExtensionApiRange } from "../extension-api.ts";
import { getEnv, spawnProcess } from "../utils/child-process.ts";
import { gitSourceIdentity, type GitSource, parseGitUrl } from "../utils/git.ts";
import { isLocalPath, resolvePath } from "../utils/paths.ts";
import { extensionApiRefusal } from "./extension-api-gate.ts";
import { createExtensionIdentityResolver } from "./extension-identity.ts";
import {
  parseSypiPackageManifest,
  type SypiExtensionManifest,
  type SypiResourceManifest,
} from "./package-manifest.ts";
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
  PackageResourceResolver,
  type PathMetadata,
  type ResourceAccumulator,
  type ResolvedPaths,
} from "./package-resource-resolver.ts";
import {
  isExactMaterializationReceipt,
  type MaterializationDecision,
  type MaterializationHandler,
  type MaterializationRequest,
} from "./package-materialization.ts";
import {
  getGitInstallPath,
  getLocalGitUpdateTarget,
  gitHasAvailableUpdate,
  installGit,
  removeGit,
  updateGit,
} from "./package-install-git.ts";
import { runManagedCommand } from "./package-install-command.ts";
import {
  getLatestNpmVersion,
  getManagedNpmInstallPath,
  getNpmInstallRoot,
  installedNpmMatchesConfiguredVersion,
  installNpm,
  resolveNpmGitFallback,
  uninstallNpm,
} from "./package-install-npm.ts";
import {
  checkForAvailableUpdates,
  updateConfiguredPackages,
  type PackageUpdateOperations,
} from "./package-manager-updates.ts";
import { hasGlobPattern, RESOURCE_TYPES, type PackageFilter } from "./package-resources.ts";

export {
  bundledCorePackageSource,
  defaultCorePackages,
  resolveBundledCoreDir,
  resolveBundledCorePackageSources,
} from "./bundled-extensions.ts";
export { getExtensionTempFolder } from "./package-resources.ts";
export type { ProgressCallback, ProgressEvent } from "./package-install-context.ts";
export type {
  PathMetadata,
  ResolvedPaths,
  ResolvedProviderAuthPackage,
  ResolvedResource,
} from "./package-resource-resolver.ts";

export { isExactMaterializationReceipt } from "./package-materialization.ts";
export type {
  MaterializationAcceptance,
  MaterializationDecision,
  MaterializationHandler,
  MaterializationRequirement,
  MaterializationRequirementKind,
  MaterializationRequirements,
  MaterializationRequest,
  RequirementDisclosure,
} from "./package-materialization.ts";

function isExactNpmVersion(version: string | undefined): boolean {
  return valid(version ?? "") !== null;
}

function getNpmVersionRange(version: string | undefined): string | undefined {
  return version ? (validRange(version) ?? undefined) : undefined;
}

function assertManifestEntriesOwned(
  packageRoot: string,
  manifest: SypiExtensionManifest | SypiResourceManifest,
): void {
  const owner = realpathSync(packageRoot);
  const extensionEntries =
    manifest.kind === "extension"
      ? [
          ...(manifest.extensions ?? []),
          ...(manifest.providerAuth ?? []).map((entry) => entry.entry),
        ]
      : [];
  const entries = [
    ...extensionEntries,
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

/** The startup path's handler: it never decides, it only declines. */
type SkipOnlyHandler = () => Promise<"skip">;
type InternalMaterializationHandler = (
  request: MaterializationRequest,
) => Promise<MaterializationDecision | "skip">;

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actualKeys = Reflect.ownKeys(value);
  return actualKeys.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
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
  private resourceResolver: PackageResourceResolver;

  constructor(options: PackageManagerOptions) {
    this.cwd = resolvePath(options.cwd);
    this.agentDir = resolvePath(options.agentDir);
    this.settingsManager = options.settingsManager;
    this.bundledCoreSources = options.bundledCoreSources ?? [];
    this.npmFallbackResolver = options.npmFallbackResolver;
    this.resourceResolver = new PackageResourceResolver(
      this.cwd,
      this.agentDir,
      this.settingsManager,
      assertManifestEntriesOwned,
    );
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

  private getPackageUpdateOperations(): PackageUpdateOperations {
    return {
      installHost: this.installHost,
      settingsManager: this.settingsManager,
      parseSource: (source) => this.parseSource(source),
      getPackageIdentity: (source, scope) => this.getPackageIdentity(source, scope),
      dedupePackages: (packages) => this.dedupePackages(packages),
      buildNoMatchingPackageMessage: (source, configuredPackages) =>
        this.buildNoMatchingPackageMessage(source, configuredPackages),
      getNpmInstallPath: (source, scope) => this.getNpmInstallPath(source, scope),
      getGitInstallPath: (source, scope) => this.getGitInstallPath(source, scope),
      getLatestNpmVersion: (packageSpec, range) => this.getLatestNpmVersion(packageSpec, range),
      gitHasAvailableUpdate: (installedPath) => this.gitHasAvailableUpdate(installedPath),
      updateGit: (source, scope) => this.updateGit(source, scope),
      withProgress: (action, source, message, operation) =>
        this.withProgress(action, source, message, operation),
    };
  }

  resolve(onMaterialization: SkipOnlyHandler): Promise<ResolvedPaths>;
  resolve(onMaterialization?: MaterializationHandler): Promise<ResolvedPaths>;
  async resolve(onMaterialization?: InternalMaterializationHandler): Promise<ResolvedPaths> {
    const accumulator = this.resourceResolver.createAccumulator();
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
      const target = this.resourceResolver.getTargetMap(accumulator, resourceType);
      const globalEntries = (globalSettings[resourceType] ?? []) as string[];
      const projectEntries = (projectSettings[resourceType] ?? []) as string[];
      this.resourceResolver.resolveLocalEntries(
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
      this.resourceResolver.resolveLocalEntries(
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

    this.resourceResolver.addAutoDiscoveredResources(
      accumulator,
      globalSettings,
      projectSettings,
      globalBaseDir,
      projectBaseDir,
    );

    return this.resourceResolver.toResolvedPaths(accumulator);
  }

  async resolveExtensionSources(
    sources: string[],
    options?: {
      local?: boolean;
      temporary?: boolean;
      onMissing?: MaterializationHandler;
    },
  ): Promise<ResolvedPaths> {
    const accumulator = this.resourceResolver.createAccumulator();
    const scope: SourceScope = options?.temporary
      ? "temporary"
      : options?.local
        ? "project"
        : "user";
    const packageSources = sources.map((source) => ({ pkg: source as PackageSource, scope }));
    await this.resolvePackageSources(packageSources, accumulator, options?.onMissing);
    return this.resourceResolver.toResolvedPaths(accumulator);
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
    await this.withProgress("install", source, `installing ${source}`, async () => {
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
          throw new Error(`path does not exist: ${resolved}`);
        }
        return;
      }
      throw new Error(`unsupported install source: ${source}`);
    });
  }

  async installAndPersist(source: string, options?: { local?: boolean }): Promise<void> {
    await this.install(source, options);
    this.preflightInstalledPackage(source, options?.local ? "project" : "user");
    this.addSourceToSettings(source, options);
  }

  /**
   * Refuse an installed package before recording it in settings. Manifest paths
   * may name symlinks, so syntactic manifest validation alone cannot establish
   * that the package owns the files it declares.
   */
  private preflightInstalledPackage(source: string, scope: InstalledSourceScope): void {
    const parsedSource = this.parseSource(source);
    const packageRoot =
      parsedSource.type === "local"
        ? this.resolvePath(parsedSource.path)
        : this.getInstalledPath(source, scope);
    if (!packageRoot) {
      throw new Error(`unable to inspect installed package: ${source}`);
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
    if (parsed.status === "absent") {
      throw new Error(
        `${source} does not declare sypi.extensionApi - update the extension package for this build`,
      );
    }

    const manifest = parsed.manifest;
    if (manifest.kind === "product") {
      throw new Error(`${source} does not declare an extension or resource package manifest`);
    }
    if (manifest.kind === "extension") {
      const refusal = extensionApiRefusal(join(packageRoot, "index.ts"), source);
      if (refusal !== undefined) throw new Error(refusal);
    }
    assertManifestEntriesOwned(packageRoot, manifest);
  }

  async remove(source: string, options?: { local?: boolean }): Promise<void> {
    const parsed = this.parseSource(source);
    const scope: SourceScope = options?.local ? "project" : "user";
    assertProjectTrustedForScope(this.installHost, scope);
    await this.withProgress("remove", source, `removing ${source}`, async () => {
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
      throw new Error(`unsupported remove source: ${source}`);
    });
  }

  async removeAndPersist(source: string, options?: { local?: boolean }): Promise<boolean> {
    await this.remove(source, options);
    return this.removeSourceFromSettings(source, options);
  }

  async update(source?: string): Promise<void> {
    await updateConfiguredPackages(this.getPackageUpdateOperations(), source);
  }

  async checkForAvailableUpdates(): Promise<PackageUpdate[]> {
    return checkForAvailableUpdates(this.getPackageUpdateOperations());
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
          !installedNpmMatchesConfiguredVersion(parsed, installedPath);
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
        this.resourceResolver.collectPackageResources(installedPath, accumulator, filter, metadata);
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
        const packageRoot = resolve(installedPath, parsed.directory ?? ".");
        metadata.baseDir = packageRoot;
        this.assertIndexedExtensionApiAgreement(packageRoot, pkg);
        this.resourceResolver.collectPackageResources(packageRoot, accumulator, filter, metadata);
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
    const identities = createExtensionIdentityResolver();
    const provided = new Set<string>();
    for (const [path, resource] of accumulator.extensions) {
      provided.add(identities.resolve(path, resource.metadata.baseDir));
    }
    for (const source of this.bundledCoreSources) {
      const sourceStr = typeof source === "string" ? source : source.source;
      const parsed = this.parseSource(sourceStr);
      if (parsed.type !== "local") continue;
      const filter = this.suppressedBundledFilter(source, parsed, provided, identities);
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
    identities: ReturnType<typeof createExtensionIdentityResolver>,
  ): PackageFilter | undefined {
    const resolvedDir = this.resolvePath(parsed.path);
    const entries =
      typeof source === "object" && source.extensions !== undefined
        ? source.extensions.filter(
            (entry) => !provided.has(identities.resolve(resolve(resolvedDir, entry), resolvedDir)),
          )
        : bundledCoreEntries(resolvedDir).filter(
            (entry) =>
              existsSync(join(resolvedDir, entry)) &&
              !provided.has(identities.resolve(join(resolvedDir, entry), resolvedDir)),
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
        throw new Error(`missing source: ${request.source}`);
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

    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(resolved);
    } catch {
      return;
    }
    if (stats.isFile()) {
      const packageRoot = dirname(resolved);
      if (
        typeof pkg !== "string" &&
        Object.hasOwn(pkg, "extensionApi") &&
        !existsSync(join(packageRoot, "package.json"))
      ) {
        return;
      }
      this.assertIndexedExtensionApiAgreement(packageRoot, pkg);
      metadata.baseDir = packageRoot;
      this.resourceResolver.addResource(accumulator.extensions, resolved, metadata, true);
      return;
    }
    if (stats.isDirectory()) {
      if (
        typeof pkg !== "string" &&
        Object.hasOwn(pkg, "extensionApi") &&
        !existsSync(join(resolved, "package.json"))
      ) {
        return;
      }
      this.assertIndexedExtensionApiAgreement(resolved, pkg);
      metadata.baseDir = resolved;
      const resources = this.resourceResolver.collectPackageResources(
        resolved,
        accumulator,
        filter,
        metadata,
      );
      if (!resources) {
        this.resourceResolver.addResource(accumulator.extensions, resolved, metadata, true);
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
      return gitSourceIdentity(parsed);
    }
    return `local:${this.resolvePath(parsed.path)}`;
  }

  private getSourceMatchKeyForSettings(source: string, scope: SourceScope): string {
    const parsed = this.parseSource(source);
    if (parsed.type === "npm") {
      return `npm:${parsed.name}`;
    }
    if (parsed.type === "git") {
      return gitSourceIdentity(parsed);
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
      return `no matching package for ${source}`;
    }
    return `no matching package for ${source} - did you mean ${suggestion}`;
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
      return gitSourceIdentity(parsed);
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
    return getManagedNpmInstallPath(this.installHost, source, scope);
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
      await this.withProgress("pull", sourceStr, `refreshing ${sourceStr}`, async () => {
        await this.updateGit(source, "temporary");
      });
    } catch {
      // Keep cached temporary checkout if refresh fails.
    }
  }

  private resolvePath(input: string): string {
    return this.resourceResolver.resolvePath(input);
  }

  private resolvePathFromBase(input: string, baseDir: string): string {
    return this.resourceResolver.resolvePathFromBase(input, baseDir);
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
    return runManagedCommand(command, args, options);
  }
}

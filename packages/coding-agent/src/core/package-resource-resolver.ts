import type { ProviderAuthPackageMode } from "@synthryn/sypi-ai";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { globSync } from "glob";
import { canonicalizePath, resolvePath } from "../utils/paths.ts";
import {
  parseSypiPackageManifest,
  type SypiExtensionManifest,
  type SypiPackageManifest,
  type SypiResourceManifest,
} from "./package-manifest.ts";
import { readExtensionGate } from "./profile.ts";
import type { SettingsManager } from "./settings-manager.ts";
import type { SourceScope } from "./package-install-context.ts";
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

interface ResourceEntry {
  metadata: PathMetadata;
  enabled: boolean;
}

interface ProviderAuthResourceEntry extends ResourceEntry {
  provider: string;
  name: string;
  modes: readonly ProviderAuthPackageMode[];
}

type AssertManifestEntriesOwned = (
  packageRoot: string,
  manifest: SypiExtensionManifest | SypiResourceManifest,
) => void;

export interface ResourceAccumulator {
  extensions: Map<string, ResourceEntry>;
  skills: Map<string, ResourceEntry>;
  prompts: Map<string, ResourceEntry>;
  themes: Map<string, ResourceEntry>;
  providerAuth: Map<string, ProviderAuthResourceEntry>;
}

/** Lower rank wins resource collision precedence. */
function resourcePrecedenceRank(metadata: PathMetadata): number {
  if (metadata.origin === "package") return 4;
  const scopeBase = metadata.scope === "project" ? 0 : 2;
  return scopeBase + (metadata.source === "local" ? 0 : 1);
}

export class PackageResourceResolver {
  private readonly cwd: string;
  private readonly agentDir: string;
  private readonly settingsManager: SettingsManager;
  private readonly assertManifestEntriesOwned: AssertManifestEntriesOwned;

  constructor(
    cwd: string,
    agentDir: string,
    settingsManager: SettingsManager,
    assertManifestEntriesOwned: AssertManifestEntriesOwned,
  ) {
    this.cwd = cwd;
    this.agentDir = agentDir;
    this.settingsManager = settingsManager;
    this.assertManifestEntriesOwned = assertManifestEntriesOwned;
  }

  resolvePath(input: string): string {
    return resolvePath(input, this.cwd, { homeDir: getHomeDir(), trim: true });
  }

  resolvePathFromBase(input: string, baseDir: string): string {
    return resolvePath(input, baseDir, { homeDir: getHomeDir(), trim: true });
  }

  collectPackageResources(
    packageRoot: string,
    accumulator: ResourceAccumulator,
    filter: PackageFilter | undefined,
    metadata: PathMetadata,
  ): boolean {
    const manifest = this.readSypiManifest(packageRoot);
    if (manifest && manifest.kind !== "product") {
      this.assertManifestEntriesOwned(packageRoot, manifest);
      if (manifest.kind === "extension") {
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
    }
    if (filter) {
      for (const resourceType of RESOURCE_TYPES) {
        const patterns = filter[resourceType];
        const target = this.getTargetMap(accumulator, resourceType);
        if (filter.autoload === false) {
          this.applyPackageDeltaFilter(
            packageRoot,
            manifest,
            patterns ?? [],
            resourceType,
            target,
            metadata,
          );
        } else if (patterns !== undefined) {
          this.applyPackageFilter(packageRoot, manifest, patterns, resourceType, target, metadata);
        } else {
          this.collectDefaultResources(packageRoot, manifest, resourceType, target, metadata);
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
        const files = collectResourceFiles(dir, resourceType);
        for (const file of files) {
          this.addResource(this.getTargetMap(accumulator, resourceType), file, metadata, true);
        }
        hasAnyDir = true;
      }
    }
    return hasAnyDir;
  }

  resolveLocalEntries(
    entries: string[],
    resourceType: ResourceType,
    target: Map<string, ResourceEntry>,
    metadata: PathMetadata,
    baseDir: string,
  ): void {
    if (entries.length === 0) return;

    const { plain, patterns } = splitPatterns(entries);
    const resolvedPlain = plain.map((path) => this.resolvePathFromBase(path, baseDir));
    const allFiles = this.collectFilesFromPaths(resolvedPlain, resourceType);

    const enabledPaths = applyPatterns(allFiles, patterns, baseDir);

    for (const file of allFiles) {
      this.addResource(target, file, metadata, enabledPaths.has(file));
    }
  }

  addAutoDiscoveredResources(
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

  addResource(
    map: Map<string, ResourceEntry>,
    path: string,
    metadata: PathMetadata,
    enabled: boolean,
  ): void {
    if (!path) return;
    if (!map.has(path)) {
      map.set(path, { metadata, enabled });
    }
  }

  createAccumulator(): ResourceAccumulator {
    return {
      extensions: new Map(),
      skills: new Map(),
      prompts: new Map(),
      themes: new Map(),
      providerAuth: new Map(),
    };
  }

  getTargetMap(
    accumulator: ResourceAccumulator,
    resourceType: ResourceType,
  ): Map<string, ResourceEntry> {
    switch (resourceType) {
      case "extensions":
        return accumulator.extensions;
      case "skills":
        return accumulator.skills;
      case "prompts":
        return accumulator.prompts;
      case "themes":
        return accumulator.themes;
    }
  }

  toResolvedPaths(accumulator: ResourceAccumulator): ResolvedPaths {
    // One profile read for the whole resolve; extensions the active profile
    // disables are filtered out here, before any module is imported.
    const profileGate = readExtensionGate({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });

    const mapToResolved = (
      entries: Map<string, ResourceEntry>,
      gate?: (path: string) => boolean,
    ): ResolvedResource[] => {
      const resolved = Array.from(entries.entries()).map(([path, { metadata, enabled }]) => ({
        path,
        enabled: enabled && (gate === undefined || gate(path)),
        metadata,
      }));
      resolved.sort(
        (left, right) =>
          resourcePrecedenceRank(left.metadata) - resourcePrecedenceRank(right.metadata),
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
          (left, right) =>
            resourcePrecedenceRank(left.metadata) - resourcePrecedenceRank(right.metadata) ||
            left.provider.localeCompare(right.provider),
        ),
    };
  }

  private collectDefaultResources(
    packageRoot: string,
    manifest: SypiPackageManifest | null,
    resourceType: ResourceType,
    target: Map<string, ResourceEntry>,
    metadata: PathMetadata,
  ): void {
    const entries = manifest === null ? undefined : manifestEntries(manifest, resourceType);
    if (entries) {
      this.addManifestEntries(entries, packageRoot, resourceType, target, metadata);
      return;
    }
    const dir = join(packageRoot, resourceType);
    if (existsSync(dir)) {
      const files = collectResourceFiles(dir, resourceType);
      for (const file of files) {
        this.addResource(target, file, metadata, true);
      }
    }
  }

  private applyPackageFilter(
    packageRoot: string,
    manifest: SypiPackageManifest | null,
    userPatterns: string[],
    resourceType: ResourceType,
    target: Map<string, ResourceEntry>,
    metadata: PathMetadata,
  ): void {
    const allFiles = this.collectManifestFiles(packageRoot, manifest, resourceType);

    if (userPatterns.length === 0) {
      // Empty array explicitly disables all resources of this type
      for (const file of allFiles) {
        this.addResource(target, file, metadata, false);
      }
      return;
    }

    const enabledByUser = applyPatterns(allFiles, userPatterns, packageRoot);

    for (const file of allFiles) {
      const enabled = enabledByUser.has(file);
      this.addResource(target, file, metadata, enabled);
    }
  }

  private applyPackageDeltaFilter(
    packageRoot: string,
    manifest: SypiPackageManifest | null,
    userPatterns: string[],
    resourceType: ResourceType,
    target: Map<string, ResourceEntry>,
    metadata: PathMetadata,
  ): void {
    if (userPatterns.length === 0) {
      return;
    }

    const allFiles = this.collectManifestFiles(packageRoot, manifest, resourceType);
    const enabledByUser = applyAutoloadDisabledPatterns(allFiles, userPatterns, packageRoot);
    for (const [filePath, enabled] of enabledByUser) {
      this.addResource(target, filePath, metadata, enabled);
    }
  }

  /** The files a package contributes for a resource type, after its manifest's own patterns. */
  private collectManifestFiles(
    packageRoot: string,
    manifest: SypiPackageManifest | null,
    resourceType: ResourceType,
  ): string[] {
    const entries = manifest === null ? undefined : manifestEntries(manifest, resourceType);
    if (entries && entries.length > 0) {
      const allFiles = this.collectFilesFromManifestEntries(entries, packageRoot, resourceType);
      const manifestPatterns = entries.filter(isOverridePattern);
      if (manifestPatterns.length === 0) return allFiles;
      return Array.from(applyPatterns(allFiles, manifestPatterns, packageRoot));
    }

    const conventionDir = join(packageRoot, resourceType);
    if (!existsSync(conventionDir)) {
      return [];
    }
    return collectResourceFiles(conventionDir, resourceType);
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
    target: Map<string, ResourceEntry>,
    metadata: PathMetadata,
  ): void {
    if (!entries) return;

    const allFiles = this.collectFilesFromManifestEntries(entries, root, resourceType);
    const patterns = entries.filter(isOverridePattern);
    const enabledPaths = applyPatterns(allFiles, patterns, root);

    for (const file of allFiles) {
      if (enabledPaths.has(file)) {
        this.addResource(target, file, metadata, true);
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

  private collectFilesFromPaths(paths: string[], resourceType: ResourceType): string[] {
    const files: string[] = [];
    for (const path of paths) {
      if (!existsSync(path)) continue;

      try {
        const stats = statSync(path);
        if (stats.isFile()) {
          files.push(path);
        } else if (stats.isDirectory()) {
          files.push(...collectResourceFiles(path, resourceType));
        }
      } catch {
        // Ignore errors
      }
    }
    return files;
  }
}

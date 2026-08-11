import { existsSync } from "node:fs";
import type { GitSource } from "../utils/git.ts";
import {
  ensureNpmProject,
  getInstalledNpmVersion,
  getNpmInstallArgs,
  getNpmInstallRoot,
  npmHasAvailableUpdate,
  runNpmCommand,
} from "./package-install-npm.ts";
import {
  isOfflineModeEnabled,
  type InstalledSourceScope,
  type NpmSource,
  type PackageInstallHost,
  type ParsedSource,
  type ProgressEvent,
  type SourceScope,
} from "./package-install-context.ts";
import type { PackageSource, SettingsManager } from "./settings-manager.ts";

const UPDATE_CHECK_CONCURRENCY = 4;
const GIT_UPDATE_CONCURRENCY = 4;

interface AvailablePackageUpdate {
  source: string;
  displayName: string;
  type: "npm" | "git";
  scope: Exclude<SourceScope, "temporary">;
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

export interface PackageUpdateOperations {
  readonly installHost: PackageInstallHost;
  readonly settingsManager: SettingsManager;
  readonly parseSource: (source: string) => ParsedSource;
  readonly getPackageIdentity: (source: string, scope?: SourceScope) => string;
  readonly dedupePackages: (
    packages: Array<{ pkg: PackageSource; scope: SourceScope }>,
  ) => Array<{ pkg: PackageSource; scope: SourceScope }>;
  readonly buildNoMatchingPackageMessage: (
    source: string,
    configuredPackages: PackageSource[],
  ) => string;
  readonly getNpmInstallPath: (source: NpmSource, scope: SourceScope) => string;
  readonly getGitInstallPath: (source: GitSource, scope: SourceScope) => string;
  readonly getLatestNpmVersion: (packageSpec: string, range?: string) => Promise<string>;
  readonly gitHasAvailableUpdate: (installedPath: string) => Promise<boolean>;
  readonly updateGit: (source: GitSource, scope: SourceScope) => Promise<void>;
  readonly withProgress: (
    action: ProgressEvent["action"],
    source: string,
    message: string,
    operation: () => Promise<void>,
  ) => Promise<void>;
}

export async function updateConfiguredPackages(
  operations: PackageUpdateOperations,
  source?: string,
): Promise<void> {
  const globalSettings = operations.settingsManager.getGlobalSettings();
  const projectSettings = operations.settingsManager.getProjectSettings();
  const identity = source ? operations.getPackageIdentity(source) : undefined;
  let matched = false;
  const updateSources: ConfiguredUpdateSource[] = [];

  for (const pkg of globalSettings.packages ?? []) {
    const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
    if (identity && operations.getPackageIdentity(sourceStr, "user") !== identity) continue;
    matched = true;
    updateSources.push({ source: sourceStr, scope: "user" });
  }
  for (const pkg of projectSettings.packages ?? []) {
    const sourceStr = typeof pkg === "string" ? pkg : pkg.source;
    if (identity && operations.getPackageIdentity(sourceStr, "project") !== identity) continue;
    matched = true;
    updateSources.push({ source: sourceStr, scope: "project" });
  }

  if (source && !matched) {
    throw new Error(
      operations.buildNoMatchingPackageMessage(source, [
        ...(globalSettings.packages ?? []),
        ...(projectSettings.packages ?? []),
      ]),
    );
  }

  await updateConfiguredSources(operations, updateSources);
}

export async function checkForAvailableUpdates(
  operations: PackageUpdateOperations,
): Promise<AvailablePackageUpdate[]> {
  if (isOfflineModeEnabled()) {
    return [];
  }

  const globalSettings = operations.settingsManager.getGlobalSettings();
  const projectSettings = operations.settingsManager.getProjectSettings();
  const allPackages: Array<{ pkg: PackageSource; scope: SourceScope }> = [];
  for (const pkg of projectSettings.packages ?? []) {
    allPackages.push({ pkg, scope: "project" });
  }
  for (const pkg of globalSettings.packages ?? []) {
    allPackages.push({ pkg, scope: "user" });
  }

  const packageSources = operations.dedupePackages(allPackages);
  const checks = packageSources
    .filter(
      (entry): entry is { pkg: PackageSource; scope: Exclude<SourceScope, "temporary"> } =>
        entry.scope !== "temporary",
    )
    .map((entry) => async (): Promise<AvailablePackageUpdate | undefined> => {
      const source = typeof entry.pkg === "string" ? entry.pkg : entry.pkg.source;
      const parsed = operations.parseSource(source);
      if (parsed.type === "local" || parsed.pinned) {
        return undefined;
      }

      if (parsed.type === "npm") {
        const installedPath = operations.getNpmInstallPath(parsed, entry.scope);
        if (!existsSync(installedPath)) {
          return undefined;
        }
        const hasUpdate = await npmHasAvailableUpdate(
          operations.installHost,
          parsed,
          installedPath,
        );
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

      const installedPath = operations.getGitInstallPath(parsed, entry.scope);
      if (!existsSync(installedPath)) {
        return undefined;
      }
      const hasUpdate = await operations.gitHasAvailableUpdate(installedPath);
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

  const results = await runWithConcurrency(checks, UPDATE_CHECK_CONCURRENCY);
  return results.filter((result): result is AvailablePackageUpdate => result !== undefined);
}

async function updateConfiguredSources(
  operations: PackageUpdateOperations,
  sources: ConfiguredUpdateSource[],
): Promise<void> {
  if (isOfflineModeEnabled() || sources.length === 0) {
    return;
  }

  const npmCandidates: NpmUpdateTarget[] = [];
  const gitCandidates: GitUpdateTarget[] = [];

  for (const entry of sources) {
    const parsed = operations.parseSource(entry.source);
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
    shouldUpdate: await shouldUpdateNpmSource(operations, entry.parsed, entry.scope),
  }));
  const npmCheckResults = await runWithConcurrency(npmCheckTasks, UPDATE_CHECK_CONCURRENCY);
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
    tasks.push(updateNpmBatch(operations, userNpmUpdates, "user"));
  }
  if (projectNpmUpdates.length > 0) {
    tasks.push(updateNpmBatch(operations, projectNpmUpdates, "project"));
  }
  if (gitCandidates.length > 0) {
    const gitTasks = gitCandidates.map(
      (entry) => async () =>
        operations.withProgress("update", entry.source, `updating ${entry.source}`, async () => {
          await operations.updateGit(entry.parsed, entry.scope);
        }),
    );
    tasks.push(runWithConcurrency(gitTasks, GIT_UPDATE_CONCURRENCY).then(() => undefined));
  }

  await Promise.all(tasks);
}

async function shouldUpdateNpmSource(
  operations: PackageUpdateOperations,
  source: NpmSource,
  scope: InstalledSourceScope,
): Promise<boolean> {
  const installedPath = operations.getNpmInstallPath(source, scope);
  const installedVersion = existsSync(installedPath)
    ? getInstalledNpmVersion(installedPath)
    : undefined;
  if (!installedVersion) {
    return true;
  }

  try {
    const targetVersion = await operations.getLatestNpmVersion(
      source.version ? source.spec : source.name,
      source.range,
    );
    return targetVersion !== installedVersion;
  } catch {
    // Preserve existing update behavior when version lookup fails.
    return true;
  }
}

async function updateNpmBatch(
  operations: PackageUpdateOperations,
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
    sources.length === 1 ? `updating ${firstSource.source}` : `updating ${scope} npm packages`;
  const specs = sources.map((entry) =>
    entry.parsed.version ? entry.parsed.spec : `${entry.parsed.name}@latest`,
  );

  await operations.withProgress("update", sourceLabel, message, async () => {
    await installNpmBatch(operations, specs, scope);
  });
}

async function installNpmBatch(
  operations: PackageUpdateOperations,
  specs: string[],
  scope: InstalledSourceScope,
): Promise<void> {
  const installRoot = getNpmInstallRoot(operations.installHost, scope, false);
  ensureNpmProject(installRoot);
  await runNpmCommand(
    operations.installHost,
    getNpmInstallArgs(operations.installHost, specs, installRoot),
  );
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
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

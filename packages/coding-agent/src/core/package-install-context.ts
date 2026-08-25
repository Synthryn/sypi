/**
 * What the npm and git installers share: the shapes they install, the host they install through,
 * and the rule that every path they touch stays inside a root the manager owns.
 *
 * The installers are free functions over a {@link PackageInstallHost} rather than methods, so the
 * two halves of the install surface (registry and repository) can be read apart from each other and
 * from the resolver that consumes what they produce. The host is deliberately narrow: process
 * execution and the git fallback are routed back through the package manager, so a call an
 * installer makes is the same call the manager would have made itself.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { CONFIG_DIR_NAME } from "../config.ts";
import type { GitSource } from "../utils/git.ts";
import { readCatalog, type IndexEntry } from "./catalog/index.ts";
import { assertManagedPath, getExtensionTempFolder } from "./package-resources.ts";
import type { SettingsManager } from "./settings-manager.ts";

/** How long a network-touching command may run before it is killed. */
export const NETWORK_TIMEOUT_MS = 10000;

export type SourceScope = "user" | "project" | "temporary";

/** A scope a package can be recorded under. A temporary checkout is never configured. */
export type InstalledSourceScope = Exclude<SourceScope, "temporary">;

export type NpmSource = {
  type: "npm";
  spec: string;
  name: string;
  version?: string;
  range?: string;
  pinned: boolean;
};

export type LocalSource = {
  type: "local";
  path: string;
};

export type ParsedSource = NpmSource | GitSource | LocalSource;

export interface ProgressEvent {
  type: "start" | "progress" | "complete" | "error";
  action: "install" | "remove" | "update" | "clone" | "pull";
  source: string;
  message?: string;
}

export type ProgressCallback = (event: ProgressEvent) => void;

/**
 * The package manager, as an installer sees it. Commands run through the host rather than being
 * spawned here so one manager owns process execution, and `installGit` is routed back through it
 * so npm's git fallback enters git installation by the same door as any other caller.
 */
export interface PackageInstallHost {
  readonly cwd: string;
  readonly agentDir: string;
  readonly settingsManager: SettingsManager;
  /**
   * Deterministic npm-to-git fallback for tests; when absent, the catalog entry's or the installed
   * copy's `repository` field answers, gated on a pinned git spec the catalog records integrity for.
   */
  readonly npmFallbackResolver: ((source: NpmSource) => GitSource | undefined) | undefined;
  emitProgress(event: ProgressEvent): void;
  runCommand(command: string, args: string[], options?: { cwd?: string }): Promise<void>;
  runCommandCapture(
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
  ): Promise<string>;
  installGit(source: GitSource, scope: SourceScope): Promise<void>;
  /** The ref an unpinned checkout reconciles to. Routed back so one resolution serves every caller. */
  getLocalGitUpdateTarget(
    installedPath: string,
  ): Promise<{ ref: string; head: string; fetchArgs: string[] }>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isOfflineModeEnabled(): boolean {
  const value = process.env["SYPI_OFFLINE"];
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

/**
 * The catalog entry whose source spec is exactly `spec`, or undefined when the install is not
 * catalog-managed (a plain source or an entry without a matching pinned spec).
 */
export function catalogEntryForSpec(
  host: PackageInstallHost,
  spec: string,
): IndexEntry | undefined {
  return readCatalog(host.cwd, host.settingsManager.isProjectTrusted()).extensions.find(
    (entry) => entry.source.kind === "remote" && entry.source.spec === spec,
  );
}

export function assertProjectTrustedForScope(host: PackageInstallHost, scope: SourceScope): void {
  if (scope === "project" && !host.settingsManager.isProjectTrusted()) {
    throw new Error("project is not trusted; refusing to access project package storage");
  }
}

export function getBaseDirForScope(host: PackageInstallHost, scope: SourceScope): string {
  if (scope === "project") {
    assertProjectTrustedForScope(host, scope);
    return join(host.cwd, CONFIG_DIR_NAME);
  }
  if (scope === "user") {
    return host.agentDir;
  }
  return host.cwd;
}

/** Join under `root`, refusing any result that escapes it. */
export function resolveManagedPath(root: string, ...parts: string[]): string {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(resolvedRoot, ...parts);
  if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error(`refusing to use path outside package install root: ${resolvedPath}`);
  }
  return resolvedPath;
}

export function getTemporaryDir(host: PackageInstallHost, prefix: string, suffix?: string): string {
  const root = resolveManagedPath(getExtensionTempFolder(host.agentDir), prefix);
  const hash = createHash("sha256")
    .update(`${prefix}-${suffix ?? ""}`)
    .digest("hex")
    .slice(0, 8);
  return resolveManagedPath(root, hash, suffix ?? "");
}

/** Refuse an install target that does not sit under the root its scope owns. */
export function assertManagedInstallPath(
  host: PackageInstallHost,
  path: string,
  scope: SourceScope,
  temporary = false,
): void {
  const root = temporary
    ? getExtensionTempFolder(host.agentDir)
    : scope === "project"
      ? join(host.cwd, CONFIG_DIR_NAME)
      : host.agentDir;
  assertManagedPath(root, path);
}

export function ensureGitIgnore(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const ignorePath = join(dir, ".gitignore");
  if (!existsSync(ignorePath)) {
    writeFileSync(ignorePath, "*\n!.gitignore\n", "utf-8");
  }
}

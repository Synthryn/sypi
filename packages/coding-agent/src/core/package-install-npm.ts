/**
 * Installing, verifying and querying a package that comes from an npm registry.
 *
 * Everything the registry half of the package manager knows lives here: which package-manager
 * binary runs and with which arguments, where a managed install root sits, what makes an install
 * verifiable against the catalog, and what happens when the registry cannot answer at all. The
 * repository half is `package-install-git.ts`; the two meet only where an npm install falls back to
 * a git checkout, and that fallback is routed back through the host so it enters git installation
 * by the ordinary door.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { maxSatisfying, rcompare, satisfies } from "semver";
import type { GitSource } from "../utils/git.ts";
import { parseGitUrl } from "../utils/git.ts";
import { markPathIgnoredByCloudSync } from "../utils/paths.ts";
import { CONFIG_DIR_NAME } from "../config.ts";
import { verifyIntegrity, type FetchedIntegrity } from "./catalog/index.ts";
import {
  assertManagedInstallPath,
  assertProjectTrustedForScope,
  catalogEntryForSpec,
  ensureGitIgnore,
  getTemporaryDir,
  isOfflineModeEnabled,
  isRecord,
  NETWORK_TIMEOUT_MS,
  resolveManagedPath,
  type NpmSource,
  type PackageInstallHost,
  type SourceScope,
} from "./package-install-context.ts";
import { assertManagedPath } from "./package-resources.ts";

// Decompression cap for integrity verification: far above any real extension
// artifact, low enough that a hostile tarball cannot balloon memory.
const MAX_VERIFIED_TARBALL_BYTES = 256 * 1024 * 1024;

export function getNpmCommand(host: PackageInstallHost): { command: string; args: string[] } {
  const configuredCommand = host.settingsManager.getNpmCommand();
  if (!configuredCommand || configuredCommand.length === 0) {
    return { command: "npm", args: [] };
  }
  const [command, ...args] = configuredCommand;
  if (!command) {
    throw new Error("Invalid npmCommand: first array entry must be a non-empty command");
  }
  return { command, args };
}

export function getPackageManagerName(host: PackageInstallHost): string {
  const npmCommand = getNpmCommand(host);
  const commandParts = [npmCommand.command, ...npmCommand.args];
  const separatorIndex = commandParts.lastIndexOf("--");
  const packageManagerCommand =
    separatorIndex >= 0 ? commandParts[separatorIndex + 1] : npmCommand.command;
  return packageManagerCommand ? basename(packageManagerCommand).replace(/\.(cmd|exe)$/i, "") : "";
}

export async function runNpmCommand(
  host: PackageInstallHost,
  args: string[],
  options?: { cwd?: string },
): Promise<void> {
  const npmCommand = getNpmCommand(host);
  await host.runCommand(npmCommand.command, [...npmCommand.args, ...args], options);
}

/**
 * Package-manager arguments for a git checkout's dependency install.
 *
 * A git source names a host and path directly — `git:`, `ssh://`, `http://`
 * and `https://` URLs plus the `git@host:path` shorthand are all accepted,
 * against any host — so the tree is attacker-choosable whenever the catalog
 * does not pin it. Only a checkout `verifyInstalledGitIntegrity` actually
 * verified may run lifecycle scripts; every other checkout installs with
 * `--ignore-scripts`, which npm, pnpm and bun all understand.
 */
export function getGitDependencyInstallArgs(host: PackageInstallHost, verified: boolean): string[] {
  const configuredCommand = host.settingsManager.getNpmCommand();
  const args =
    configuredCommand && configuredCommand.length > 0 ? ["install"] : ["install", "--omit=dev"];
  if (!verified) {
    args.push("--ignore-scripts");
  }
  return args;
}

export function getNpmInstallArgs(
  host: PackageInstallHost,
  specs: string[],
  installRoot: string,
): string[] {
  const packageManagerName = getPackageManagerName(host);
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

export function getNpmInstallRoot(
  host: PackageInstallHost,
  scope: SourceScope,
  temporary: boolean,
): string {
  if (temporary) {
    return getTemporaryDir(host, "npm");
  }
  if (scope === "project") {
    assertProjectTrustedForScope(host, scope);
    return join(host.cwd, CONFIG_DIR_NAME, "npm");
  }
  return join(host.agentDir, "npm");
}

/**
 * The managed node_modules path of one npm package, refused when the name
 * escapes the install root. The npm spec name grammar admits dots, so
 * `npm:../..` parses as a package named `../..`; joined blindly that addresses
 * a tree outside the root, which the install reads from and a failed integrity
 * check removes.
 */
export function resolveNpmPackagePath(installRoot: string, name: string): string {
  return resolveManagedPath(join(installRoot, "node_modules"), name);
}

export function getManagedNpmInstallPath(
  host: PackageInstallHost,
  source: NpmSource,
  scope: SourceScope,
): string {
  return resolveNpmPackagePath(getNpmInstallRoot(host, scope, scope === "temporary"), source.name);
}

export function getNpmInstallPath(
  host: PackageInstallHost,
  source: NpmSource,
  scope: SourceScope,
): string {
  return getManagedNpmInstallPath(host, source, scope);
}

export function assertManagedNpmDependencyPaths(installRoot: string): void {
  assertManagedPath(installRoot, join(installRoot, "package.json"));
  assertManagedPath(installRoot, join(installRoot, "node_modules"));
}

export function ensureNpmProject(installRoot: string): void {
  assertManagedNpmDependencyPaths(installRoot);
  const packageJsonPath = join(installRoot, "package.json");
  if (!existsSync(installRoot)) {
    mkdirSync(installRoot, { recursive: true });
  }
  markPathIgnoredByCloudSync(installRoot);
  ensureGitIgnore(installRoot);
  if (!existsSync(packageJsonPath)) {
    const pkgJson = { name: "sypi-extensions", private: true };
    writeFileSync(packageJsonPath, JSON.stringify(pkgJson, null, 2), "utf-8");
  }
}

/**
 * Refuse a catalog-verified npm install up front when the configured
 * package manager cannot produce an integrity source. Only npm writes the
 * package-lock.json that {@link verifyInstalledNpmIntegrity} reads; bun and
 * pnpm write their own lockfile shapes, so the recorded sha512 could never
 * be checked and the install would always fail after the package manager
 * already ran — refuse before any command runs instead.
 */
export function assertVerifiableNpmIntegritySource(
  host: PackageInstallHost,
  source: NpmSource,
): void {
  const entry = catalogEntryForSpec(host, `npm:${source.spec}`);
  if (entry === undefined || entry.source.kind !== "remote") return;
  if (entry.source.integrity === undefined) return;
  const packageManagerName = getPackageManagerName(host);
  if (packageManagerName !== "bun" && packageManagerName !== "pnpm") return;
  throw new Error(
    `integrity verification for npm:${source.spec} requires npm's package-lock.json and ` +
      `${packageManagerName} does not write one - refusing install (configure npm for catalog installs)`,
  );
}

export async function installNpm(
  host: PackageInstallHost,
  source: NpmSource,
  scope: SourceScope,
  temporary: boolean,
): Promise<void> {
  assertVerifiableNpmIntegritySource(host, source);
  const installRoot = getNpmInstallRoot(host, scope, temporary);
  assertManagedInstallPath(host, installRoot, scope, temporary);
  // Refuse a name that would land outside node_modules before the package
  // manager ever runs, not only when the install path is next computed.
  resolveNpmPackagePath(installRoot, source.name);
  ensureNpmProject(installRoot);
  try {
    await runNpmCommand(host, getNpmInstallArgs(host, [source.spec], installRoot));
  } catch (error) {
    // npm down or the package is missing from the registry: fall back to the
    // package's own git repository instead of failing the install outright.
    if (isOfflineModeEnabled()) throw error;
    const fallback = resolveNpmGitFallback(host, source, installRoot);
    if (fallback === undefined) throw error;
    host.emitProgress({
      type: "progress",
      action: "install",
      source: source.spec,
      message: `npm install failed; falling back to git ${fallback.repo}`,
    });
    await host.installGit(fallback, scope);
    return;
  }
  await verifyInstalledNpmIntegrity(host, source, installRoot, scope);
}

/**
 * The sha512 tarball integrity npm records for one installed package, from
 * the install root's package-lock.json (npm emits it transitively from the
 * registry metadata). Both lockfile v1 `dependencies` and v2/v3 `packages`
 * shapes are read; anything else returns undefined.
 */
export function readNpmLockfileIntegrity(installRoot: string, name: string): string | undefined {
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
    // vouch for the install-root package, and the key resolved against the
    // lockfile's directory must land on the install root's own copy —
    // realpathed, because the traversal shape exists exactly when the root
    // is reached through a symlink — never elsewhere on disk.
    const ownCopies = new Set([join(resolve(installRoot), "node_modules", name)]);
    try {
      ownCopies.add(join(realpathSync(installRoot), "node_modules", name));
    } catch {
      // Unreadable install root: the lexical location is the only valid copy.
    }
    for (const [key, value] of Object.entries(lock.packages ?? {})) {
      if (
        key.endsWith(`node_modules/${name}`) &&
        key.split("node_modules/").length === 2 &&
        typeof value.integrity === "string" &&
        ownCopies.has(resolve(installRoot, key))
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
async function readInstalledTarballTarSha512(
  host: PackageInstallHost,
  installRoot: string,
  name: string,
): Promise<string | undefined> {
  const lockfileIntegrity = readNpmLockfileIntegrity(installRoot, name);
  const sri = lockfileIntegrity?.split(/\s+/u).find((part) => part.startsWith("sha512-"));
  if (sri === undefined) return undefined;
  const digest = sri.slice("sha512-".length);
  const hex = Buffer.from(digest, "base64").toString("hex");
  if (hex.length !== 128) return undefined;
  const npmCommand = getNpmCommand(host);
  let cacheDir: string;
  try {
    cacheDir = (
      await host.runCommandCapture(
        npmCommand.command,
        [...npmCommand.args, "config", "get", "cache"],
        { cwd: host.cwd, timeoutMs: NETWORK_TIMEOUT_MS },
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
export async function verifyInstalledNpmIntegrity(
  host: PackageInstallHost,
  source: NpmSource,
  installRoot: string,
  scope: SourceScope,
): Promise<void> {
  const entry = catalogEntryForSpec(host, `npm:${source.spec}`);
  if (entry === undefined || entry.source.kind !== "remote") return;
  const recorded = entry.source.integrity;
  if (recorded === undefined) return;
  const sha512 = await readInstalledTarballTarSha512(host, installRoot, source.name);
  const fetched: FetchedIntegrity = sha512 === undefined ? {} : { sha512 };
  if (verifyIntegrity(entry, fetched)) return;
  rmSync(getManagedNpmInstallPath(host, source, scope), { recursive: true, force: true });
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
 * A git source to fall back to when npm cannot install a package, or
 * undefined when none is known. An injected resolver wins (deterministic for
 * tests); otherwise the catalog entry's `repository` field answers first
 * (deterministic, no extra network), and the repository field of an
 * already-installed copy is the last resort. Both repository fields pass
 * through {@link verifiableRepositoryFallback}, so an unpinned or
 * catalog-unverifiable repository is refused rather than cloned.
 */
export function resolveNpmGitFallback(
  host: PackageInstallHost,
  source: NpmSource,
  installRoot: string,
): GitSource | undefined {
  const injected = host.npmFallbackResolver?.(source);
  if (injected !== undefined) return injected;
  const catalogFallback = catalogRepositoryFallback(host, source);
  if (catalogFallback !== undefined) return catalogFallback;
  const packageJsonPath = join(resolveNpmPackagePath(installRoot, source.name), "package.json");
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
    return verifiableRepositoryFallback(host, repoUrl);
  } catch {
    return undefined;
  }
}

/**
 * The catalog entry's repository as a git source, or undefined. Subject to
 * the pin-and-verify gate of {@link verifiableRepositoryFallback} like every
 * repository fallback.
 */
function catalogRepositoryFallback(
  host: PackageInstallHost,
  source: NpmSource,
): GitSource | undefined {
  const entry = catalogEntryForSpec(host, `npm:${source.spec}`);
  if (entry?.repository === undefined) return undefined;
  return verifiableRepositoryFallback(host, entry.repository);
}

/**
 * A repository URL as a git fallback source, or undefined. Only a pinned
 * repository whose git spec the catalog itself records with integrity may
 * answer: anything else (today every official entry's repository is the
 * unpinned monorepo root, and an installed copy's own `repository` field is
 * untrusted package metadata) would clone a tree `verifyInstalledGitIntegrity`
 * cannot check, so the fallback refuses instead.
 */
function verifiableRepositoryFallback(
  host: PackageInstallHost,
  repoUrl: string,
): GitSource | undefined {
  const parsed = parseGitUrl(repoUrl);
  if (parsed === null || parsed.ref === undefined) return undefined;
  const spec = `git:${parsed.host}/${parsed.path}@${parsed.ref}`;
  const gitEntry = catalogEntryForSpec(host, spec);
  if (gitEntry?.source.kind !== "remote" || gitEntry.source.integrity === undefined) {
    return undefined;
  }
  return parsed;
}

export async function uninstallNpm(
  host: PackageInstallHost,
  source: NpmSource,
  scope: SourceScope,
): Promise<void> {
  const installRoot = getNpmInstallRoot(host, scope, false);
  assertManagedInstallPath(host, installRoot, scope);
  assertManagedNpmDependencyPaths(installRoot);
  if (!existsSync(installRoot)) {
    return;
  }
  const packageManagerName = getPackageManagerName(host);
  if (packageManagerName === "bun") {
    await runNpmCommand(host, ["uninstall", source.name, "--cwd", installRoot]);
    return;
  }
  const args = ["uninstall", source.name, "--prefix", installRoot];
  if (packageManagerName !== "pnpm") {
    args.push("--legacy-peer-deps");
  }
  await runNpmCommand(host, args);
}

export function getInstalledNpmVersion(installedPath: string): string | undefined {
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

export async function installedNpmMatchesConfiguredVersion(
  source: NpmSource,
  installedPath: string,
): Promise<boolean> {
  const installedVersion = getInstalledNpmVersion(installedPath);
  if (!installedVersion) {
    return false;
  }
  return source.range ? satisfies(installedVersion, source.range) : true;
}

export async function npmHasAvailableUpdate(
  host: PackageInstallHost,
  source: NpmSource,
  installedPath: string,
): Promise<boolean> {
  if (isOfflineModeEnabled()) {
    return false;
  }

  const installedVersion = getInstalledNpmVersion(installedPath);
  if (!installedVersion) {
    return false;
  }

  try {
    const targetVersion = await getLatestNpmVersion(
      host,
      source.version ? source.spec : source.name,
      source.range,
    );
    return targetVersion !== installedVersion;
  } catch {
    return false;
  }
}

export async function getLatestNpmVersion(
  host: PackageInstallHost,
  packageSpec: string,
  range?: string,
): Promise<string> {
  const npmCommand = getNpmCommand(host);
  const stdout = await host.runCommandCapture(
    npmCommand.command,
    [...npmCommand.args, "view", packageSpec, "version", "--json"],
    { cwd: host.cwd, timeoutMs: NETWORK_TIMEOUT_MS },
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

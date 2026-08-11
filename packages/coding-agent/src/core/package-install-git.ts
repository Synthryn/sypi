/**
 * Installing, updating and querying a package that comes from a git repository.
 *
 * A git source names a host and path directly, so unless the catalog pins it the tree is
 * attacker-choosable. That shapes the order everything here works in: fetch and reset first, verify
 * the checkout against the catalog second, and only then let a dependency install run — because a
 * dependency install is the first step that can execute code out of the tree. A checkout that fails
 * verification is removed rather than kept, so a retry re-fetches instead of a later resolve
 * loading something nobody vouched for.
 */

import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CONFIG_DIR_NAME } from "../config.ts";
import { gitSourceSpec, type GitSource } from "../utils/git.ts";
import { verifyIntegrity } from "./catalog/index.ts";
import {
  assertManagedInstallPath,
  assertProjectTrustedForScope,
  catalogEntryForSpec,
  ensureGitIgnore,
  getTemporaryDir,
  isOfflineModeEnabled,
  NETWORK_TIMEOUT_MS,
  resolveManagedPath,
  type PackageInstallHost,
  type SourceScope,
} from "./package-install-context.ts";
import { getGitDependencyInstallArgs, runNpmCommand } from "./package-install-npm.ts";
import { assertManagedPath } from "./package-resources.ts";

/** The catalog spec a git source is recorded under. */
function gitCatalogSpec(source: GitSource): string {
  return gitSourceSpec(source);
}

/**
 * Whether a git source is pinned to a ref the catalog records an integrity
 * for — the only state in which {@link verifyInstalledGitIntegrity} checks
 * anything, and so the only state in which the checked-out tree is known
 * content rather than whatever the remote served.
 */
function isCatalogVerifiedGitSource(host: PackageInstallHost, source: GitSource): boolean {
  if (source.ref === undefined) return false;
  const entry = catalogEntryForSpec(host, gitCatalogSpec(source));
  return entry?.source.kind === "remote" && entry.source.integrity !== undefined;
}

/**
 * Verify a catalog-managed git checkout against the entry's recorded commit
 * sha. The ref is resolved locally after checkout; a mismatch refuses the
 * install (the caller drops the checkout). The check is a local rev-parse,
 * so it runs in offline mode too.
 */
export async function verifyInstalledGitIntegrity(
  host: PackageInstallHost,
  source: GitSource,
  targetDir: string,
): Promise<void> {
  const spec = gitCatalogSpec(source);
  const entry = catalogEntryForSpec(host, spec);
  if (entry === undefined || entry.source.kind !== "remote") return;
  const recorded = entry.source.integrity;
  if (recorded === undefined) return;
  const head = await host.runCommandCapture("git", ["rev-parse", "HEAD"], {
    cwd: targetDir,
    timeoutMs: NETWORK_TIMEOUT_MS,
  });
  const commitSha = head.trim();
  if (verifyIntegrity(entry, { commitSha })) return;
  throw new Error(
    `integrity verification failed for ${spec}: checked out ${commitSha} does not match catalog ${recorded} - refusing install`,
  );
}

function getGitInstallRoot(host: PackageInstallHost, scope: SourceScope): string | undefined {
  if (scope === "temporary") {
    return undefined;
  }
  if (scope === "project") {
    assertProjectTrustedForScope(host, scope);
    return join(host.cwd, CONFIG_DIR_NAME, "git");
  }
  return join(host.agentDir, "git");
}

export function getGitInstallPath(
  host: PackageInstallHost,
  source: GitSource,
  scope: SourceScope,
): string {
  if (scope === "temporary") {
    return getTemporaryDir(host, `git-${source.host}`, source.path);
  }
  const installRoot = getGitInstallRoot(host, scope);
  if (!installRoot) {
    throw new Error("missing git install root");
  }
  return resolveManagedPath(installRoot, source.host, source.path);
}

export async function installGit(
  host: PackageInstallHost,
  source: GitSource,
  scope: SourceScope,
): Promise<void> {
  const targetDir = getGitInstallPath(host, source, scope);
  assertManagedInstallPath(host, targetDir, scope);
  if (existsSync(targetDir)) {
    await reconcileGitCheckout(host, source, targetDir);
    return;
  }
  const gitRoot = getGitInstallRoot(host, scope);
  if (gitRoot) {
    ensureGitIgnore(gitRoot);
  }
  mkdirSync(dirname(targetDir), { recursive: true });

  try {
    await host.runCommand("git", [
      "clone",
      ...(source.ref === undefined ? [] : ["--no-checkout"]),
      source.repo,
      targetDir,
    ]);
    await checkoutRequestedGitRef(host, source, targetDir);
    await verifyInstalledGitIntegrity(host, source, targetDir);
    await installGitDependencies(host, source, targetDir);
  } catch (error) {
    rmSync(targetDir, { recursive: true, force: true });
    pruneEmptyGitParents(targetDir, gitRoot);
    throw error;
  }
}

async function checkoutRequestedGitRef(
  host: PackageInstallHost,
  source: GitSource,
  targetDir: string,
): Promise<void> {
  if (source.ref === undefined) return;
  try {
    await host.runCommand("git", ["fetch", "origin", source.ref], { cwd: targetDir });
    await host.runCommand("git", ["checkout", "--detach", "FETCH_HEAD"], { cwd: targetDir });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `unable to check out git ref "${source.ref}" from ${gitSourceSpec(source)} - verify the ref exists and is accessible: ${reason}`,
      { cause: error },
    );
  }
}

export async function updateGit(
  host: PackageInstallHost,
  source: GitSource,
  scope: SourceScope,
): Promise<void> {
  const targetDir = getGitInstallPath(host, source, scope);
  assertManagedInstallPath(host, targetDir, scope);
  if (!existsSync(targetDir)) {
    await host.installGit(source, scope);
    return;
  }
  await reconcileGitCheckout(host, source, targetDir);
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
async function reconcileGitCheckout(
  host: PackageInstallHost,
  source: GitSource,
  targetDir: string,
): Promise<void> {
  let moved: boolean;
  if (source.ref) {
    moved = await ensureGitRef(host, targetDir, ["fetch", "origin", source.ref], "FETCH_HEAD");
  } else {
    const target = await host.getLocalGitUpdateTarget(targetDir);
    moved = await ensureGitRef(host, targetDir, target.fetchArgs, target.ref);
  }
  try {
    await verifyInstalledGitIntegrity(host, source, targetDir);
  } catch (error) {
    rmSync(targetDir, { recursive: true, force: true });
    throw error;
  }
  if (moved) {
    await installGitDependencies(host, source, targetDir);
  }
}

/**
 * Reset a checkout to the fetched ref. Returns whether the head moved, so
 * the caller can skip the dependency install when nothing changed. Never
 * runs package-manager commands itself: the caller verifies integrity
 * first, keeping unverified trees' lifecycle scripts from executing.
 */
async function ensureGitRef(
  host: PackageInstallHost,
  targetDir: string,
  fetchArgs: string[],
  ref: string,
): Promise<boolean> {
  // Fetch only the ref we will reset to, avoiding unrelated branch/tag noise.
  await host.runCommand("git", fetchArgs, { cwd: targetDir });

  const localHead = await host.runCommandCapture("git", ["rev-parse", "HEAD"], {
    cwd: targetDir,
    timeoutMs: NETWORK_TIMEOUT_MS,
  });
  const commitRef = `${ref}^{commit}`;
  const targetHead = await host.runCommandCapture("git", ["rev-parse", commitRef], {
    cwd: targetDir,
    timeoutMs: NETWORK_TIMEOUT_MS,
  });
  if (localHead.trim() === targetHead.trim()) {
    return false;
  }

  await host.runCommand("git", ["reset", "--hard", commitRef], { cwd: targetDir });

  // Clean untracked files (extensions should be pristine)
  await host.runCommand("git", ["clean", "-fdx"], { cwd: targetDir });
  return true;
}

async function installGitDependencies(
  host: PackageInstallHost,
  source: GitSource,
  targetDir: string,
): Promise<void> {
  const packageRoot =
    source.directory === undefined ? targetDir : join(targetDir, source.directory);
  const installRoot = existsSync(join(targetDir, "package.json")) ? targetDir : packageRoot;
  const packageJsonPath = join(installRoot, "package.json");
  if (!existsSync(packageJsonPath)) return;
  assertManagedGitDependencyPaths(installRoot);
  await runNpmCommand(
    host,
    getGitDependencyInstallArgs(host, isCatalogVerifiedGitSource(host, source)),
    {
      cwd: installRoot,
    },
  );
}

function assertManagedGitDependencyPaths(targetDir: string): void {
  assertManagedPath(targetDir, join(targetDir, "package.json"));
  assertManagedPath(targetDir, join(targetDir, "node_modules"));
}

export async function removeGit(
  host: PackageInstallHost,
  source: GitSource,
  scope: SourceScope,
): Promise<void> {
  const targetDir = getGitInstallPath(host, source, scope);
  assertManagedInstallPath(host, targetDir, scope);
  if (!existsSync(targetDir)) return;
  rmSync(targetDir, { recursive: true, force: true });
  pruneEmptyGitParents(targetDir, getGitInstallRoot(host, scope));
}

function pruneEmptyGitParents(targetDir: string, installRoot: string | undefined): void {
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

export async function gitHasAvailableUpdate(
  host: PackageInstallHost,
  installedPath: string,
): Promise<boolean> {
  if (isOfflineModeEnabled()) {
    return false;
  }

  try {
    const localHead = await host.runCommandCapture("git", ["rev-parse", "HEAD"], {
      cwd: installedPath,
      timeoutMs: NETWORK_TIMEOUT_MS,
    });
    const remoteHead = await getRemoteGitHead(host, installedPath);
    return localHead.trim() !== remoteHead.trim();
  } catch {
    return false;
  }
}

async function getRemoteGitHead(host: PackageInstallHost, installedPath: string): Promise<string> {
  const upstreamRef = await getGitUpstreamRef(host, installedPath);
  if (upstreamRef) {
    const remoteHead = await runGitRemoteCommand(host, installedPath, [
      "ls-remote",
      "origin",
      upstreamRef,
    ]);
    const match = remoteHead.match(/^([0-9a-f]{40})\s+/m);
    if (match?.[1]) {
      return match[1];
    }
  }

  const remoteHead = await runGitRemoteCommand(host, installedPath, [
    "ls-remote",
    "origin",
    "HEAD",
  ]);
  const match = remoteHead.match(/^([0-9a-f]{40})\s+HEAD$/m);
  if (!match?.[1]) {
    throw new Error("failed to determine remote HEAD");
  }
  return match[1];
}

export async function getLocalGitUpdateTarget(
  host: PackageInstallHost,
  installedPath: string,
): Promise<{ ref: string; head: string; fetchArgs: string[] }> {
  try {
    const upstream = await host.runCommandCapture(
      "git",
      ["rev-parse", "--abbrev-ref", "@{upstream}"],
      {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      },
    );
    const trimmedUpstream = upstream.trim();
    if (!trimmedUpstream.startsWith("origin/")) {
      throw new Error(`unsupported upstream remote: ${trimmedUpstream}`);
    }
    const branch = trimmedUpstream.slice("origin/".length);
    if (!branch) {
      throw new Error("missing upstream branch name");
    }
    const head = await host.runCommandCapture("git", ["rev-parse", "@{upstream}"], {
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
    await host
      .runCommand("git", ["remote", "set-head", "origin", "-a"], {
        cwd: installedPath,
      })
      .catch(() => {});
    const head = await host
      .runCommandCapture("git", ["rev-parse", "origin/HEAD"], {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      })
      .catch(() => "");
    const originHeadRef = await host
      .runCommandCapture("git", ["symbolic-ref", "refs/remotes/origin/HEAD"], {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      })
      .catch(() => "");
    const originBranch = originHeadRef.trim().replace(/^refs\/remotes\/origin\//, "");
    if (originBranch) {
      return {
        ref: "origin/HEAD",
        head,
        fetchArgs: [
          "fetch",
          "--prune",
          "--no-tags",
          "origin",
          `+refs/heads/${originBranch}:refs/remotes/origin/${originBranch}`,
        ],
      };
    }
    const currentBranch = await host
      .runCommandCapture("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      })
      .catch(() => "");
    const currentBranchName = currentBranch.trim();
    if (currentBranchName && currentBranchName !== "HEAD") {
      const currentHead = await host.runCommandCapture("git", ["rev-parse", "HEAD"], {
        cwd: installedPath,
        timeoutMs: NETWORK_TIMEOUT_MS,
      });
      return {
        ref: `origin/${currentBranchName}`,
        head: currentHead,
        fetchArgs: [
          "fetch",
          "--prune",
          "--no-tags",
          "origin",
          `+refs/heads/${currentBranchName}:refs/remotes/origin/${currentBranchName}`,
        ],
      };
    }
    if (head.trim()) {
      return {
        ref: "origin/HEAD",
        head,
        fetchArgs: ["fetch", "--prune", "--no-tags", "origin", "+HEAD:refs/remotes/origin/HEAD"],
      };
    }
    throw new Error(
      "unable to determine git default branch from origin/HEAD or current checkout; specify a ref explicitly",
    );
  }
}

async function getGitUpstreamRef(
  host: PackageInstallHost,
  installedPath: string,
): Promise<string | undefined> {
  try {
    const upstream = await host.runCommandCapture(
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

function runGitRemoteCommand(
  host: PackageInstallHost,
  installedPath: string,
  args: string[],
): Promise<string> {
  return host.runCommandCapture("git", args, {
    cwd: installedPath,
    timeoutMs: NETWORK_TIMEOUT_MS,
    env: {
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

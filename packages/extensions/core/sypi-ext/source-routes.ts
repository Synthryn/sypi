/**
 * sypi-ext/source-routes — derive the two package-manager sources an indexed
 * extension can use. Git entries carry a repository ref and, for this
 * monorepo, the package directory as a source fragment.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { IndexEntry } from "@synthryn/sypi-coding-agent/extension-api";

const PRODUCTION_BRANCH = "master";
const SYPI_REPOSITORY = { host: "github.com", path: "Synthryn/sypi" } as const;

interface GitRepository {
  readonly host: string;
  readonly path: string;
}

interface GitTree {
  readonly ref: string;
  readonly directory?: string;
}

interface SourceRouteContext {
  readonly checkoutRoot?: string;
  readonly sypiBranch?: string;
}

export interface EntrySourceRoutes {
  readonly localSource?: string;
  readonly gitSource?: string;
}

function repositoryIdentity(repository: GitRepository): string {
  return `${repository.host.toLowerCase()}/${repository.path.replace(/\.git$/u, "").toLowerCase()}`;
}

function isSypiRepository(repository: GitRepository): boolean {
  return repositoryIdentity(repository) === repositoryIdentity(SYPI_REPOSITORY);
}

function decodeSafePath(value: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return undefined;
  }
  if (
    decoded === "" ||
    decoded.startsWith("/") ||
    decoded.includes("\\") ||
    decoded.split("/").some((part) => part === "" || part === "." || part === "..") ||
    Array.from(decoded).some((char) => char.charCodeAt(0) < 0x20)
  ) {
    return undefined;
  }
  return decoded;
}

function parseRepository(repository: string): GitRepository | undefined {
  const scp = repository.match(/^git@([^:]+):(.+)$/u);
  if (scp !== null) {
    const host = scp[1] ?? "";
    const path = decodeSafePath(scp[2]?.replace(/\.git$/u, "") ?? "");
    return host === "" || path === undefined ? undefined : { host, path };
  }
  try {
    const parsed = new URL(repository);
    const path = decodeSafePath(parsed.pathname.replace(/^\/+|\/+$/gu, "").replace(/\.git$/u, ""));
    return path === undefined || parsed.hostname === ""
      ? undefined
      : { host: parsed.hostname, path };
  } catch {
    return undefined;
  }
}

function parseHomepageTree(homepage: string | undefined): GitTree | undefined {
  if (homepage === undefined) return undefined;
  try {
    const parts = new URL(homepage).pathname.split("/").filter((part) => part !== "");
    const treeIndex = parts.indexOf("tree");
    if (treeIndex < 0) return { ref: "main" };
    const ref = decodeSafePath(parts[treeIndex + 1] ?? "");
    if (ref === undefined) return undefined;
    const directoryParts = parts.slice(treeIndex + 2).map(decodeSafePath);
    if (directoryParts.some((part): part is undefined => part === undefined)) return undefined;
    const directory = directoryParts.join("/");
    return directory === "" ? { ref } : { ref, directory };
  } catch {
    return undefined;
  }
}

/** Read one harmless git fact; a non-git working directory is a normal install case. */
function gitOutput(cwd: string, args: readonly string[]): string | undefined {
  try {
    const output = execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const value = output.trim();
    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

/** Locate a real SyPi checkout so development installs can use uncommitted files. */
function currentSypiCheckoutRoot(cwd: string | undefined): string | undefined {
  if (cwd === undefined) return undefined;
  const root = gitOutput(cwd, ["rev-parse", "--show-toplevel"]);
  if (root === undefined) return undefined;
  const resolvedRoot = resolve(root);
  if (
    !existsSync(join(resolvedRoot, "packages", "coding-agent")) ||
    !existsSync(join(resolvedRoot, "packages", "extensions"))
  ) {
    return undefined;
  }
  try {
    const packageJson: unknown = JSON.parse(
      readFileSync(join(resolvedRoot, "package.json"), "utf8"),
    );
    if (typeof packageJson !== "object" || packageJson === null || Array.isArray(packageJson)) {
      return undefined;
    }
    const packageRecord = packageJson as { readonly name?: unknown };
    return packageRecord.name === "sypi" ? resolvedRoot : undefined;
  } catch {
    return undefined;
  }
}

/** Use the checked-out branch only when the working tree is this repository. */
function currentSypiBranch(repository: GitRepository, cwd: string | undefined): string | undefined {
  if (!isSypiRepository(repository) || cwd === undefined) return undefined;
  const origin = gitOutput(cwd, ["remote", "get-url", "origin"]);
  if (origin === undefined) return undefined;
  const localRepository = parseRepository(origin);
  if (localRepository === undefined || !isSypiRepository(localRepository)) return undefined;
  return decodeSafePath(gitOutput(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]) ?? "");
}

/** Snapshot repository facts once before resolving a catalog-sized batch. */
function sourceRouteContext(cwd: string | undefined): SourceRouteContext {
  const checkoutRoot = currentSypiCheckoutRoot(cwd);
  const sypiBranch = currentSypiBranch(SYPI_REPOSITORY, cwd);
  return {
    ...(checkoutRoot === undefined ? {} : { checkoutRoot }),
    ...(sypiBranch === undefined ? {} : { sypiBranch }),
  };
}

function resolvedRef(
  repository: GitRepository,
  catalogRef: string,
  cwd: string | undefined,
  context?: SourceRouteContext,
): string {
  const branch =
    context === undefined
      ? currentSypiBranch(repository, cwd)
      : isSypiRepository(repository)
        ? context.sypiBranch
        : undefined;
  return branch ?? (isSypiRepository(repository) ? PRODUCTION_BRANCH : catalogRef);
}

function rewriteGitSourceRef(
  source: string,
  cwd: string | undefined,
  context?: SourceRouteContext,
): string {
  if (!source.startsWith("git:")) return source;
  const withoutPrefix = source.slice("git:".length);
  const directorySeparator = withoutPrefix.indexOf("#");
  const base = directorySeparator < 0 ? withoutPrefix : withoutPrefix.slice(0, directorySeparator);
  const directory = directorySeparator < 0 ? "" : withoutPrefix.slice(directorySeparator);
  const refSeparator = base.indexOf("@");
  if (refSeparator < 0) return source;
  const repository = parseRepository(`https://${base.slice(0, refSeparator)}`);
  const ref = base.slice(refSeparator + 1);
  if (repository === undefined || ref === "" || !isSypiRepository(repository)) return source;
  const nextRef =
    ref === "main" || ref === PRODUCTION_BRANCH ? resolvedRef(repository, ref, cwd, context) : ref;
  return nextRef === ref
    ? source
    : `git:${repository.host}/${repository.path}@${nextRef}${directory}`;
}

/** Resolve a direct SyPi Git source against the active working tree. */
export function resolveGitSourceForCwd(source: string, cwd: string): string {
  return rewriteGitSourceRef(source, cwd);
}

function checkoutSourceWithContext(
  entry: IndexEntry,
  cwd: string | undefined,
  context?: SourceRouteContext,
): string | undefined {
  const repository = entry.repository === undefined ? undefined : parseRepository(entry.repository);
  if (repository === undefined || !isSypiRepository(repository)) return undefined;
  const tree = parseHomepageTree(entry.homepage);
  const root =
    context?.checkoutRoot ?? (context === undefined ? currentSypiCheckoutRoot(cwd) : undefined);
  if (tree?.directory === undefined || root === undefined) return undefined;
  const packageDir = resolve(root, tree.directory);
  return existsSync(join(packageDir, "package.json")) ? packageDir : undefined;
}

/** Return the matching package inside the active checkout, when one exists. */
export function checkoutSourceForEntry(entry: IndexEntry, cwd?: string): string | undefined {
  return checkoutSourceWithContext(entry, cwd);
}

function gitSourceWithContext(
  entry: IndexEntry,
  cwd: string | undefined,
  context?: SourceRouteContext,
): string | undefined {
  if (entry.source.kind === "remote" && entry.source.spec.startsWith("git:")) {
    return rewriteGitSourceRef(entry.source.spec, cwd, context);
  }
  const repository = entry.repository === undefined ? undefined : parseRepository(entry.repository);
  if (repository === undefined) return undefined;
  const tree = parseHomepageTree(entry.homepage);
  if (tree === undefined) return undefined;
  const ref = resolvedRef(repository, tree.ref, cwd, context);
  return `git:${repository.host}/${repository.path}@${ref}${
    tree.directory === undefined ? "" : `#${tree.directory}`
  }`;
}

/** The Git source for an indexed package, including its monorepo directory. */
export function gitSourceForEntry(entry: IndexEntry, cwd?: string): string | undefined {
  return gitSourceWithContext(entry, cwd);
}

/** Resolve local and Git channels for a catalog with one repository probe. */
export function sourceRoutesForEntries(
  entries: readonly IndexEntry[],
  cwd?: string,
): EntrySourceRoutes[] {
  const context = sourceRouteContext(cwd);
  return entries.map((entry) => {
    const localSource = checkoutSourceWithContext(entry, cwd, context);
    const gitSource = gitSourceWithContext(entry, cwd, context);
    return {
      ...(localSource === undefined ? {} : { localSource }),
      ...(gitSource === undefined ? {} : { gitSource }),
    };
  });
}

/** The selected install channel's source, always retaining the prefix. */
export function installSourceForEntry(
  entry: IndexEntry,
  method: "npm" | "git",
  cwd?: string,
): string | undefined {
  if (method === "git") return checkoutSourceForEntry(entry, cwd) ?? gitSourceForEntry(entry, cwd);
  if (entry.source.kind === "remote" && entry.source.spec.startsWith("npm:")) {
    return entry.source.spec;
  }
  return entry.extension.trim() === "" ? undefined : `npm:${entry.extension}`;
}

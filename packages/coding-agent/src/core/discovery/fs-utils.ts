/**
 * Filesystem helpers for discovery. Failures are recorded as issues rather
 * than thrown: a missing path is a normal "nothing here", while an unreadable
 * path is a diagnostic so it cannot be mistaken for an empty result.
 */
import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { dirname, join } from "node:path";
import type { CapabilityScope, DiscoveryIssue, HarnessSourceId } from "./types.ts";

/**
 * The slice of fs.Stats discovery relies on. Kept structural because oxlint's
 * type-aware pass resolves the @types/node Stats interface as an error type.
 */
export interface FileStats {
  isDirectory(): boolean;
  isFile(): boolean;
  readonly mode: number;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isBenignMissingError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { readonly code?: unknown }).code
      : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

export function listDirEntries(
  dir: string,
  source: HarnessSourceId,
  scope: CapabilityScope,
  issues: DiscoveryIssue[],
): Dirent[] | undefined {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (isBenignMissingError(error)) return undefined;
    issues.push({
      source,
      scope,
      path: dir,
      code: "unreadable-dir",
      message: `could not read directory ${dir}: ${errorMessage(error)}`,
    });
    return undefined;
  }
}

export function readTextFileSafe(
  file: string | undefined,
  source: HarnessSourceId,
  scope: CapabilityScope,
  issues: DiscoveryIssue[],
): string | undefined {
  if (file === undefined) return undefined;
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (isBenignMissingError(error)) return undefined;
    issues.push({
      source,
      scope,
      path: file,
      code: "unreadable-file",
      message: `could not read ${file}: ${errorMessage(error)}`,
    });
    return undefined;
  }
}

/** statSync that follows symlinks (used for extension dirs) or reports nothing. */
export function tryStat(path: string): FileStats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

export function isExecutable(file: string): boolean {
  try {
    return (statSync(file).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** cwd, then each parent up to the filesystem root. */
export function walkUpAncestors(start: string): string[] {
  const ancestors: string[] = [];
  let current = start;
  for (;;) {
    ancestors.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return ancestors;
}

/** Nearest ancestor (cwd first) containing a directory named `name`. */
export function findProjectDir(cwd: string, name: string): string | undefined {
  for (const ancestor of walkUpAncestors(cwd)) {
    const candidate = join(ancestor, name);
    if (tryStat(candidate)?.isDirectory()) return candidate;
  }
  return undefined;
}

export function maybeJoin(dir: string | undefined, ...sub: string[]): string | undefined {
  return dir === undefined ? undefined : join(dir, ...sub);
}

/** First existing file in order; undefined entries and missing files skipped. */
export function firstExisting(files: readonly (string | undefined)[]): string | undefined {
  for (const file of files) {
    if (file === undefined) continue;
    if (existsSync(file)) return file;
  }
  return undefined;
}

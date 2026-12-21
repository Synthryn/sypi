import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/** Where a session's folder sits in git: its repository (shared by every worktree) and its own worktree. */
export interface WorktreeGroup {
  /** The repository's common git directory, or the folder itself outside git. */
  readonly repository: string;
  /** The worktree's top directory, or the folder itself outside git. */
  readonly worktree: string;
  readonly label: string;
}

const cache = new Map<string, WorktreeGroup>();

/** The common git directory a `.git` entry leads to; `undefined` when it is neither a directory nor a readable pointer. */
function commonDir(entry: string): string | undefined {
  try {
    if (statSync(entry).isDirectory()) return entry;
    const pointer = /^gitdir:\s*(.+)$/mu.exec(readFileSync(entry, "utf8"))?.[1]?.trim();
    if (pointer === undefined) return undefined;
    const gitDir = resolve(dirname(entry), pointer);
    const common = join(gitDir, "commondir");
    return existsSync(common) ? resolve(gitDir, readFileSync(common, "utf8").trim()) : gitDir;
  } catch {
    return undefined;
  }
}

/** Reads `.git` entries upward from `folder`; nothing is run. Folders outside git stand alone. */
export function worktreeOf(folder: string): WorktreeGroup {
  const known = cache.get(folder);
  if (known !== undefined) return known;
  let found: WorktreeGroup = {
    repository: folder,
    worktree: folder,
    label: basename(folder) || folder,
  };
  for (let dir = folder; ; dir = dirname(dir)) {
    const common = commonDir(join(dir, ".git"));
    if (common !== undefined) {
      const repoDir = basename(common) === ".git" ? dirname(common) : common;
      const repo = basename(repoDir).replace(/\.git$/u, "");
      const own = resolve(dir) === resolve(repoDir);
      found = {
        repository: common,
        worktree: dir,
        label: own ? repo : `${repo} · ${basename(dir)}`,
      };
      break;
    }
    if (dirname(dir) === dir) break;
  }
  if (cache.size > 256) cache.clear();
  cache.set(folder, found);
  return found;
}

/** Keeps the absolute-path guard in one place: only absolute recorded folders are read. */
export const groupOfFolder = (folder: string | undefined): WorktreeGroup | undefined =>
  folder !== undefined && isAbsolute(folder) ? worktreeOf(folder) : undefined;

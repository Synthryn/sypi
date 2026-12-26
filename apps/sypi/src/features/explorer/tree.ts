import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { ExplorerConfig } from "../../config/domains/explorer.ts";
import { ignored } from "./glob.ts";
import { ignoredBy, listedFiles } from "./git.ts";

export interface Entry {
  readonly name: string;
  /** Workspace-relative, `/`-separated. */
  readonly path: string;
  readonly dir: boolean;
  readonly size: number;
  readonly modified: number;
}

/** What a tree reads: the settings that decide which entries show and in what order. */
export type TreeOptions = Pick<
  ExplorerConfig,
  "showHidden" | "respectGitignore" | "ignore" | "sort" | "foldersFirst" | "maxDepth" | "maxEntries"
>;

/** Rows of one drawn tree; a deeper or wider tree stops here and says so. */
const ROW_LIMIT = 2000;
/** Files and time a filter spends walking a folder git cannot list; past either it says it was cut. */
const WALK_LIMIT = 200_000;
const WALK_MS = 5000;

const byName = (a: Entry, b: Entry) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** What the person may see of a path: not git's own, not hidden by setting, not in the ignore list. */
function allowed(path: string, options: TreeOptions): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    name !== ".git" &&
    (options.showHidden || !name.startsWith(".")) &&
    !ignored(path, options.ignore)
  );
}

/** The listing of one folder: filtered, sorted and cut to `maxEntries`, with how many were cut. */
export async function listDirectory(
  workspace: string,
  folder: string,
  options: TreeOptions,
  inRepo: boolean,
): Promise<{ readonly entries: readonly Entry[]; readonly left: number }> {
  let names: { name: string; dir: boolean }[];
  try {
    names = (await readdir(join(workspace, folder), { withFileTypes: true })).map((item) => ({
      name: item.name,
      dir: item.isDirectory(),
    }));
  } catch {
    return { entries: [], left: 0 };
  }
  const path = (name: string) => (folder === "" ? name : `${folder}/${name}`);
  const key = (item: { name: string; dir: boolean }) =>
    item.dir ? `${path(item.name)}/` : path(item.name);
  let kept = names.filter((item) => allowed(path(item.name), options));
  if (options.respectGitignore && inRepo) {
    const skip = await ignoredBy(workspace, kept.map(key));
    if (skip) kept = kept.filter((item) => !skip.has(key(item)));
  }
  const needsStat = options.sort !== "name";
  const entries = await Promise.all(
    kept.map(async (item): Promise<Entry> => {
      const stats = needsStat
        ? await lstat(join(workspace, path(item.name))).catch(() => undefined)
        : undefined;
      return {
        name: item.name,
        path: path(item.name),
        dir: item.dir,
        size: stats?.size ?? 0,
        modified: stats?.mtimeMs ?? 0,
      };
    }),
  );
  entries.sort((a, b) => {
    if (options.foldersFirst && a.dir !== b.dir) return a.dir ? -1 : 1;
    if (options.sort === "modified" && a.modified !== b.modified) return b.modified - a.modified;
    if (options.sort === "size" && a.size !== b.size) return b.size - a.size;
    return byName(a, b);
  });
  return {
    entries: entries.slice(0, options.maxEntries),
    left: Math.max(0, entries.length - options.maxEntries),
  };
}

export interface Row {
  /** The path, or `more:<folder>` for the line that says a folder was cut. */
  readonly id: string;
  readonly name: string;
  readonly dir: boolean;
  readonly depth: number;
  readonly open: boolean;
  /** For a `more` line: how many entries are not listed. */
  readonly left: number;
}

export interface Tree {
  readonly rows: readonly Row[];
  /** Whether the tree stopped at the row limit. */
  readonly capped: boolean;
}

/** The rows of the folders the person opened, depth first; only opened folders are read. */
export async function treeRows(
  workspace: string,
  open: ReadonlySet<string>,
  options: TreeOptions,
  inRepo: boolean,
): Promise<Tree> {
  const rows: Row[] = [];
  let capped = false;
  const walk = async (folder: string, depth: number): Promise<void> => {
    const { entries, left } = await listDirectory(workspace, folder, options, inRepo);
    for (const entry of entries) {
      if (rows.length >= ROW_LIMIT) {
        capped = true;
        return;
      }
      const opened = entry.dir && open.has(entry.path) && depth < options.maxDepth;
      rows.push({ id: entry.path, name: entry.name, dir: entry.dir, depth, open: opened, left: 0 });
      if (opened) await walk(entry.path, depth + 1);
    }
    if (left > 0 && rows.length < ROW_LIMIT)
      rows.push({ id: `more:${folder}`, name: "", dir: false, depth, open: false, left });
  };
  await walk("", 0);
  return { rows, capped };
}

/** The files a filter searches, and whether the walk stopped before it had them all. */
export interface Listing {
  readonly files: readonly string[];
  readonly cut: boolean;
}

/** Every file path under the workspace that passes the filters: git's list, else a bounded walk. */
export async function listFiles(
  workspace: string,
  options: TreeOptions,
  inRepo: boolean,
): Promise<Listing> {
  const listed = options.respectGitignore && inRepo ? await listedFiles(workspace) : undefined;
  if (listed) return { files: listed, cut: false };
  const files: string[] = [];
  const stack = [""];
  const deadline = Date.now() + WALK_MS;
  let cut = false;
  for (let folder = stack.pop(); folder !== undefined; folder = stack.pop()) {
    if (files.length >= WALK_LIMIT || Date.now() > deadline) return { files, cut: true };
    const depth = folder === "" ? 0 : folder.split("/").length;
    const { entries } = await listDirectory(
      workspace,
      folder,
      { ...options, maxEntries: Infinity, sort: "name" },
      inRepo,
    );
    for (const entry of entries) {
      if (!entry.dir) files.push(entry.path);
      else if (depth < options.maxDepth + 4) stack.push(entry.path);
      else cut = true;
    }
  }
  return { files, cut };
}

const nameOf = (path: string) => (path.split("/").at(-1) ?? path).toLowerCase();

/** The files whose path holds every word of the filter, those whose name does first. */
export async function searchRows(
  workspace: string,
  filter: string,
  options: TreeOptions,
  inRepo: boolean,
  /** Kept by the caller while the filter box is in use; listed here when absent. */
  listing?: Listing,
): Promise<Tree> {
  const { files, cut } = listing ?? (await listFiles(workspace, options, inRepo));
  const words = filter
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const hits: string[] = [];
  for (const path of files) {
    const lower = path.toLowerCase();
    if (!words.every((word) => lower.includes(word))) continue;
    const parts = path.split("/");
    if (parts.some((_, at) => !allowed(parts.slice(0, at + 1).join("/"), options))) continue;
    hits.push(path);
  }
  const first = words[0] ?? "";
  hits.sort(
    (a, b) =>
      Number(nameOf(b).includes(first)) - Number(nameOf(a).includes(first)) ||
      a.length - b.length ||
      a.localeCompare(b),
  );
  const shown = hits.slice(0, ROW_LIMIT);
  return {
    rows: shown.map((path) => ({
      id: path,
      name: path,
      dir: false,
      depth: 0,
      open: false,
      left: 0,
    })),
    capped: cut || hits.length > shown.length,
  };
}

import type { ExternalItem, ExternalSource } from "../../runtime/profile-transfer.ts";

/**
 * What other tools left on this machine, as a file tree: a tool's folder (`~/.claude`), a skills
 * folder inside it, or a settings file holding MCP servers. Pure, so any page that lists a scan
 * (onboarding, Settings) draws the same tree.
 */
export interface ImportFolder {
  /** The full path; unique in the tree. `.` is the project. */
  readonly key: string;
  /** The path below the parent folder, as shown. */
  readonly label: string;
  readonly folders: readonly ImportFolder[];
  readonly items: readonly ExternalItem[];
}

export type ImportRow =
  | { readonly kind: "all"; readonly items: readonly ExternalItem[] }
  | {
      readonly kind: "folder";
      readonly folder: ImportFolder;
      readonly depth: number;
      readonly open: boolean;
    }
  | {
      readonly kind: "item";
      readonly item: ExternalItem;
      readonly depth: number;
    }
  | {
      readonly kind: "more";
      readonly folder: ImportFolder;
      readonly depth: number;
      readonly left: number;
    };

/** Which folders are open and how many extra pages of each one are shown. */
export interface ImportTreeView {
  readonly open: readonly string[];
  readonly more: Readonly<Record<string, number>>;
}

export const PROJECT_FOLDER = ".";
/** The "import everything" row covers these two tools' folders (and `~/.claude.json`). */
const EVERYTHING = /^~\/\.(?:codex|claude)(?:\/|\.json$)/u;

/** The folder an item sits in: an MCP server's settings file, a skill's skills folder, else the file's folder. */
function containerOf(item: ExternalItem): string {
  if (item.kind === "mcp") return item.path;
  const tail = item.kind === "skill" ? `/${item.label}/SKILL.md` : `/${item.label}`;
  if (item.path.endsWith(tail)) return item.path.slice(0, -tail.length);
  return item.path === item.label ? PROJECT_FOLDER : item.path;
}

/**
 * `~/.claude/skills` is `~/.claude` then `skills`, and a chosen folder outside the home is a root of
 * its own the same way; a project path hangs under the project folder.
 */
function segmentsOf(container: string): readonly string[] {
  if (container === "~" || container === PROJECT_FOLDER) return [container];
  for (const root of ["~/", "/"]) {
    if (!container.startsWith(root)) continue;
    const [first = "", ...rest] = container.slice(root.length).split("/");
    return [`${root}${first}`, ...rest];
  }
  return [PROJECT_FOLDER, ...container.split("/")];
}

interface Building {
  readonly key: string;
  readonly label: string;
  readonly folders: Map<string, Building>;
  readonly items: ExternalItem[];
}

/** A folder holding nothing but one folder shows as one row: `~/Library/…/User/mcp.json`. */
function frozen(node: Building): ImportFolder {
  const [only] = node.folders.values();
  if (node.key !== PROJECT_FOLDER && node.items.length === 0 && node.folders.size === 1 && only)
    return frozen({ ...only, label: `${node.label}/${only.label}` });
  return {
    key: node.key,
    label: node.label,
    folders: [...node.folders.values()].map(frozen),
    items: node.items,
  };
}

const trees = new WeakMap<readonly ExternalSource[], readonly ImportFolder[]>();

/** The scan as folders: home folders first in the scan's order, the project last. */
export function importTree(found: readonly ExternalSource[]): readonly ImportFolder[] {
  const known = trees.get(found);
  if (known !== undefined) return known;
  const roots = new Map<string, Building>();
  for (const item of found.flatMap((source) => source.items)) {
    let level = roots;
    let node: Building | undefined;
    for (const segment of segmentsOf(containerOf(item))) {
      const key = node === undefined ? segment : `${node.key}/${segment}`;
      node = level.get(segment) ?? {
        key,
        label: segment,
        folders: new Map(),
        items: [],
      };
      level.set(segment, node);
      level = node.folders;
    }
    node?.items.push(item);
  }
  const tree = [...roots.values()]
    .toSorted((a, b) => Number(a.key === PROJECT_FOLDER) - Number(b.key === PROJECT_FOLDER))
    .map(frozen);
  trees.set(found, tree);
  return tree;
}

/** Every item in the folder and the folders inside it. */
export function itemsUnder(folder: ImportFolder): readonly ExternalItem[] {
  return [...folder.folders.flatMap(itemsUnder), ...folder.items];
}

/** The top folders start open, so the first look shows files, not just tool names. */
export const openAtFirst = (found: readonly ExternalSource[]): readonly string[] =>
  importTree(found).map((folder) => folder.key);

/**
 * The rows on screen: the "import everything" row when `.codex` or `.claude` has something to
 * take, then the open folders' contents, `page` children at a time with a "load more" row after.
 */
export function importRows(
  found: readonly ExternalSource[],
  view: ImportTreeView,
  page: number,
): readonly ImportRow[] {
  const rows: ImportRow[] = [];
  const everything = found
    .flatMap((source) => source.items)
    .filter((item) => item.blocked === undefined && EVERYTHING.test(item.path));
  if (everything.length > 0) rows.push({ kind: "all", items: everything });
  const walk = (folder: ImportFolder, depth: number): void => {
    const open = view.open.includes(folder.key);
    rows.push({ kind: "folder", folder, depth, open });
    if (!open) return;
    const children = [...folder.folders, ...folder.items];
    const shown = Math.max(1, page) * (1 + (view.more[folder.key] ?? 0));
    for (const child of children.slice(0, shown)) {
      if ("folders" in child) walk(child, depth + 1);
      else rows.push({ kind: "item", item: child, depth: depth + 1 });
    }
    if (children.length > shown)
      rows.push({
        kind: "more",
        folder,
        depth: depth + 1,
        left: children.length - shown,
      });
  };
  for (const folder of importTree(found)) walk(folder, 0);
  return rows;
}

/**
 * Pick every importable item of `items`, or put them all back when each is already picked. A server
 * whose id a picked server already has is left out: one import cannot hold two servers of one id.
 */
export function pickAll(
  found: readonly ExternalSource[],
  picked: readonly string[],
  items: readonly ExternalItem[],
): readonly string[] {
  const takeable = items.filter((item) => item.blocked === undefined);
  if (takeable.length > 0 && takeable.every((item) => picked.includes(item.id)))
    return picked.filter((id) => !takeable.some((item) => item.id === id));
  const all = found.flatMap((source) => source.items);
  const servers = new Set(
    all.filter((item) => picked.includes(item.id)).flatMap((item) => item.server?.id ?? []),
  );
  const next = [...picked];
  for (const item of takeable) {
    if (next.includes(item.id)) continue;
    const server = item.server?.id;
    if (server !== undefined && servers.has(server)) continue;
    if (server !== undefined) servers.add(server);
    next.push(item.id);
  }
  return next;
}

/** A scan shown as a tree with what is picked and highlighted: the state any page listing a scan keeps. */
export interface ImportTreeState extends ImportTreeView {
  readonly found: readonly ExternalSource[];
  /** Ids of the found items picked for the import. */
  readonly picked: readonly string[];
  /** The highlighted row. */
  readonly cursor: number;
}

type TreeChange = Partial<ImportTreeState>;

/** A fresh scan: nothing picked, the top folders open, the first row highlighted. */
export const startTree = (found: readonly ExternalSource[]): ImportTreeState => ({
  found,
  picked: [],
  cursor: 0,
  open: openAtFirst(found),
  more: {},
});

const rowsIn = (tree: ImportTreeState, page: number): readonly ImportRow[] =>
  importRows(tree.found, tree, page);

/** The picked items, in the scan's order. */
export const pickedItems = (tree: ImportTreeState): readonly ExternalItem[] =>
  tree.found.flatMap((source) => source.items).filter((item) => tree.picked.includes(item.id));

const opened = (tree: ImportTreeState, key: string, open: boolean): TreeChange => {
  const others = tree.open.filter((k) => k !== key);
  return { open: open ? [...others, key] : others };
};

/** The row `by` rows away is highlighted, stopping at either end. */
export const moveTree = (tree: ImportTreeState, page: number, by: number): TreeChange => ({
  cursor: Math.max(0, Math.min(rowsIn(tree, page).length - 1, tree.cursor + by)),
});

/** "Load more" at `at` shows the next page of its folder; any other row changes nothing. */
export function loadMoreTree(tree: ImportTreeState, page: number, at: number): TreeChange {
  const row = rowsIn(tree, page)[at];
  if (row?.kind !== "more") return {};
  return {
    more: {
      ...tree.more,
      [row.folder.key]: (tree.more[row.folder.key] ?? 0) + 1,
    },
  };
}

/**
 * Space on a row (or a click): an item is picked or put back, a folder or the "everything" row
 * picks all it holds, "load more" shows the next page. A blocked item takes the highlight and
 * `blocked` says why.
 */
export function pickTree(
  tree: ImportTreeState,
  page: number,
  at = tree.cursor,
): { readonly change: TreeChange; readonly blocked?: string } {
  const row = rowsIn(tree, page)[at];
  if (row === undefined) return { change: {} };
  if (row.kind === "more") return { change: { cursor: at, ...loadMoreTree(tree, page, at) } };
  if (row.kind === "item" && row.item.blocked !== undefined)
    return { change: { cursor: at }, blocked: row.item.blocked };
  const items =
    row.kind === "all" ? row.items : row.kind === "folder" ? itemsUnder(row.folder) : [row.item];
  return {
    change: { cursor: at, picked: pickAll(tree.found, tree.picked, items) },
  };
}

/** Enter or a click on a folder opens or closes it; on "load more" shows the next page. `undefined`: not such a row. */
export function activateTree(
  tree: ImportTreeState,
  page: number,
  at = tree.cursor,
): TreeChange | undefined {
  const row = rowsIn(tree, page)[at];
  if (row?.kind === "more") return loadMoreTree(tree, page, at);
  if (row?.kind !== "folder") return undefined;
  return { cursor: at, ...opened(tree, row.folder.key, !row.open) };
}

/**
 * Right opens a closed folder, then steps into it; Left closes an open folder, else goes to the
 * folder holding the row. `undefined`: there was nothing to do (the page may use the key).
 */
export function sideTree(
  tree: ImportTreeState,
  page: number,
  direction: 1 | -1,
): TreeChange | undefined {
  const all = rowsIn(tree, page);
  const at = tree.cursor;
  const row = all[at];
  if (row === undefined || row.kind === "all") return undefined;
  if (row.kind === "folder" && row.open === (direction === -1))
    return opened(tree, row.folder.key, direction === 1);
  if (direction === 1) return row.kind === "folder" ? moveTree(tree, page, 1) : undefined;
  const parent = all.findLastIndex(
    (other, i) => i < at && other.kind === "folder" && other.depth === row.depth - 1,
  );
  return parent < 0 ? undefined : { cursor: parent };
}

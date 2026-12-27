import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { treeRows, type Row, type Tree, type TreeOptions } from "./tree.ts";
import { realPath } from "../../../../../packages/protocol/src/real-path.ts";

/** Prefix of the id of a heading row: one directory the session added. */
const ROOT_PREFIX = "root:";

const home = homedir();
const tilde = (path: string): string =>
  path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

/**
 * The tree of each added directory under a heading of its own. Ids are absolute paths (the
 * workspace's are relative), so an added root's rows never collide with the workspace's; a heading
 * opens like a folder and its folders open with the same set of ids.
 */
export async function addedRows(
  roots: readonly string[],
  open: ReadonlySet<string>,
  options: TreeOptions,
): Promise<Tree> {
  const rows: Row[] = [];
  let capped = false;
  for (const root of roots) {
    const id = `${ROOT_PREFIX}${root}`;
    const opened = open.has(id);
    rows.push({ id, name: tilde(root), dir: true, depth: 0, open: opened, left: 0 });
    if (!opened) continue;
    const inner = new Set(
      [...open]
        .filter((entry) => entry.startsWith(`${root}/`))
        .map((entry) => entry.slice(root.length + 1)),
    );
    // No git list here: an added root is read as plain folders.
    const tree = await treeRows(root, inner, { ...options, respectGitignore: false }, false);
    capped ||= tree.capped;
    for (const row of tree.rows) {
      const more = row.id.startsWith("more:");
      rows.push({
        ...row,
        id: more ? `more:${root}/${row.id.slice(5)}` : `${root}/${row.id}`,
        depth: row.depth + 1,
      });
    }
  }
  return { rows, capped };
}

/**
 * The physical path of the absolute `path` when it lies inside one of `roots` after links are
 * followed and is not git's own folder; `undefined` otherwise.
 */
export function insideRoots(roots: readonly string[], path: string): string | undefined {
  if (!isAbsolute(path)) return undefined;
  try {
    const real = realPath(path);
    return roots.some((root) => {
      const rest = relative(realPath(root), real);
      return (
        rest !== "" &&
        rest !== ".." &&
        !rest.startsWith(`..${sep}`) &&
        !isAbsolute(rest) &&
        !rest.split(sep).includes(".git")
      );
    })
      ? real
      : undefined;
  } catch {
    return undefined;
  }
}

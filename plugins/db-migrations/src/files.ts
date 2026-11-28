import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

export type State = "applied" | "pending" | "failed" | "unknown";

/** One migration as the files show it. */
export interface Entry {
  /** What status outputs name it by. */
  readonly id: string;
  /** Shown to the person. */
  readonly name: string;
  /** Workspace-relative files: the ones the panel shows. */
  readonly files: readonly string[];
}

export const exists = (root: string, rel: string): boolean => existsSync(join(root, rel));

/** The start of a file, or "" when it cannot be read. */
export function head(root: string, rel: string, bytes = 8192): string {
  try {
    return readFileSync(join(root, rel)).subarray(0, bytes).toString("utf8");
  } catch {
    return "";
  }
}

/** The names in a folder, sorted; each says whether it is a folder. */
export function list(root: string, rel: string): { name: string; dir: boolean }[] {
  try {
    return readdirSync(join(root, rel), { withFileTypes: true })
      .map((entry) => ({ name: entry.name, dir: entry.isDirectory() }))
      .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
}

export const isDir = (root: string, rel: string): boolean => {
  try {
    return statSync(join(root, rel)).isDirectory();
  } catch {
    return false;
  }
};

const MAX_ENTRIES = 500;
export const stem = (file: string): string => basename(file, extname(file));

/** `0001_init.up.sql` and `0001_init.down.sql` are one migration: the name without direction and extension. */
const keyOf = (file: string): string =>
  file.replace(/\.(up|down)\.sql$/u, "").replace(/\.[^.]+$/u, "");

/** Files in a folder that match, grouped into migrations by name. */
export function fileEntries(root: string, dir: string, match: RegExp, prefix = ""): Entry[] {
  const groups = new Map<string, string[]>();
  for (const { name, dir: folder } of list(root, dir)) {
    if (folder || !match.test(name)) continue;
    const key = keyOf(name);
    groups.set(key, [...(groups.get(key) ?? []), `${dir}/${name}`]);
  }
  return [...groups]
    .slice(-MAX_ENTRIES)
    .map(([key, files]) => ({ id: `${prefix}${key}`, name: key, files: orderUpFirst(files) }));
}

const orderUpFirst = (files: string[]): string[] =>
  files.toSorted((a, b) => Number(a.endsWith(".down.sql")) - Number(b.endsWith(".down.sql")));

/** One folder a migration, the files inside it (`migration.sql`; `up.sql` and `down.sql`) its text. */
export function folderEntries(root: string, dir: string, inside: readonly string[]): Entry[] {
  return list(root, dir)
    .filter((entry) => entry.dir)
    .slice(-MAX_ENTRIES)
    .map(({ name }) => ({
      id: name,
      name,
      files: inside.map((file) => `${dir}/${name}/${file}`).filter((rel) => exists(root, rel)),
    }));
}

const SKIP = /^(node_modules|venv|env|site-packages|__pycache__)$/u;

/** Django keeps migrations in each app's `migrations` folder: found up to four levels down. */
export function appEntries(root: string, from = "", depth = 4): Entry[] {
  const found: Entry[] = [];
  for (const { name, dir } of list(root, from)) {
    if (!dir || SKIP.test(name) || name.startsWith(".")) continue;
    const rel = from === "" ? name : `${from}/${name}`;
    if (name === "migrations") {
      const app = basename(from);
      for (const file of list(root, rel))
        if (!file.dir && file.name.endsWith(".py") && file.name !== "__init__.py")
          found.push({
            id: `${app}.${stem(file.name)}`,
            name: `${app}/${stem(file.name)}`,
            files: [`${rel}/${file.name}`],
          });
    } else if (depth > 1) found.push(...appEntries(root, rel, depth - 1));
  }
  return found.slice(-MAX_ENTRIES);
}

/** Alembic revisions in chain order (oldest first); files without a readable chain keep name order. */
export function alembicEntries(root: string, dir: string): Entry[] {
  const parsed = fileEntries(root, dir, /^(?!__init__).*\.py$/u).map((entry) => {
    const text = head(root, entry.files[0] ?? "", 4096);
    const revision = /^revision\s*(?::[^=]+)?=\s*["']([^"']+)["']/mu.exec(text)?.[1];
    const down = /^down_revision\s*(?::[^=]+)?=\s*["']([^"']+)["']/mu.exec(text)?.[1];
    return { entry: { ...entry, id: revision ?? entry.id }, down };
  });
  const byDown = new Map<string, typeof parsed>();
  for (const item of parsed)
    byDown.set(item.down ?? "", [...(byDown.get(item.down ?? "") ?? []), item]);
  const known = new Set(parsed.map((item) => item.entry.id));
  const ordered: Entry[] = [];
  const seen = new Set<string>();
  const walk = (parent: string) => {
    for (const item of byDown.get(parent) ?? []) {
      if (seen.has(item.entry.id)) continue;
      seen.add(item.entry.id);
      ordered.push(item.entry);
      walk(item.entry.id);
    }
  };
  walk("");
  for (const item of parsed) if (item.down !== undefined && !known.has(item.down)) walk(item.down);
  return [...ordered, ...parsed.map((item) => item.entry).filter((entry) => !seen.has(entry.id))];
}

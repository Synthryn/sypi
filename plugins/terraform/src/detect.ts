import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";

const SKIP = new Set(["node_modules", "modules", "module", "vendor"]);
const LIMIT = 4000;
/** What marks a directory of .tf files as something you run, not a child module that is called. */
const ROOTY = /^\s*(provider\s+"|backend\s+"|terraform\s*\{)/mu;

const exists = (path: string) => {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
};

function isRoot(dir: string, files: readonly string[]): boolean {
  if (exists(join(dir, ".terraform")) || exists(join(dir, ".terraform.lock.hcl"))) return true;
  if (files.some((name) => name === "terraform.tfstate")) return true;
  return files
    .filter((name) => name.endsWith(".tf"))
    .slice(0, 16)
    .some((name) => {
      try {
        return ROOTY.test(readFileSync(join(dir, name), "utf8").slice(0, 65536));
      } catch {
        return false;
      }
    });
}

/**
 * Directories below `workspace` (as relative paths, "." for the workspace itself) that hold a root module.
 * shortcut: a heuristic over file names and top-level blocks, not module resolution; a root module
 * that has none of provider, backend, terraform blocks or a .terraform folder is missed.
 */
export function findRoots(workspace: string, depth: number): string[] {
  const found: string[] = [];
  let seen = 0;
  const walk = (relative: string, level: number) => {
    const dir = join(workspace, relative);
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    if (files.some((name) => name.endsWith(".tf")) && isRoot(dir, files))
      found.push(relative === "" ? "." : relative);
    if (level >= depth) return;
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
      if (++seen > LIMIT) return;
      walk(relative === "" ? entry.name : join(relative, entry.name), level + 1);
    }
  };
  walk("", 0);
  return found;
}

import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";

const globs = new Map<string, RegExp>();
function matches(name: string, pattern: string): boolean {
  let re = globs.get(pattern);
  if (!re) {
    re = new RegExp(
      `^${pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, ".*")}$`,
      "u",
    );
    globs.set(pattern, re);
  }
  return re.test(name);
}

/** Whether a scan skips the entry: hidden names and the names the `ignore` setting lists. */
export const ignored = (name: string, config: Configuration) =>
  name.startsWith(".") || config.ignore.some((pattern) => matches(name, pattern));

/**
 * The regular files under `root` (workspace-relative, `/`-separated), sorted by name, folders first-visited in order.
 * Links are not followed. Stops at `limit` files and says so.
 */
export function walk(
  workspace: string,
  root: string,
  config: Configuration,
  limit: number,
): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  let truncated = false;
  const visit = (rel: string) => {
    let entries;
    try {
      entries = readdirSync(join(workspace, rel), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (truncated) return;
      if (ignored(entry.name, config)) continue;
      const path = rel === "" || rel === "." ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) {
        if (files.length >= limit) truncated = true;
        else files.push(path);
      }
    }
  };
  visit(root.replace(/\/+$/u, ""));
  return { files, truncated };
}

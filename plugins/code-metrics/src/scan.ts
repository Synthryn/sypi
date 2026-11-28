import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { matcher } from "../../dep-graph/src/scan.ts";
import type { Configuration } from "./config.ts";
import { languageOf, type Language } from "./languages.ts";

/** Runs git in the workspace, read-only; undefined when it is not a repository or git fails. */
export function git(
  workspace: string,
  args: readonly string[],
  timeout = 20000,
): string | undefined {
  try {
    return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
      cwd: workspace,
      timeout,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    }).toString("utf8");
  } catch {
    return undefined;
  }
}

/** Outside git: a plain walk that never follows links and skips dot folders. */
function walk(workspace: string, skip: (path: string) => boolean): string[] {
  const paths: string[] = [];
  const visit = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(join(workspace, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.name.startsWith(".") || skip(`${path}/`)) continue;
      if (entry.isDirectory()) {
        if (depth < 16) visit(path, depth + 1);
      } else if (entry.isFile()) paths.push(path);
    }
  };
  visit("", 0);
  return paths;
}

export interface Listing {
  readonly files: readonly { readonly path: string; readonly language: Language }[];
  /** Whether the listing stopped at `maxFiles`. */
  readonly capped: boolean;
}

/** The workspace's files in the measured languages, after the include and exclude globs. */
export function list(workspace: string, config: Configuration): Listing {
  const excluded = matcher(config.exclude);
  const included = config.include.length === 0 ? () => true : matcher(config.include);
  const listed = git(workspace, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const all = listed === undefined ? walk(workspace, excluded) : [...new Set(listed.split("\0"))];
  const files = all
    .flatMap((path) => {
      const language = path === "" ? undefined : languageOf(path);
      return language !== undefined &&
        config.languages.includes(language.id) &&
        !excluded(path) &&
        included(path)
        ? [{ path, language }]
        : [];
    })
    .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: files.slice(0, config.maxFiles), capped: files.length > config.maxFiles };
}

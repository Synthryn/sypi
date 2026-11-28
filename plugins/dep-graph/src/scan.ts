import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Configuration, Language } from "./config.ts";

const EXTENSIONS: Readonly<Record<string, Language>> = {
  ".ts": "ts",
  ".tsx": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".js": "ts",
  ".jsx": "ts",
  ".mjs": "ts",
  ".cjs": "ts",
  ".py": "py",
  ".go": "go",
  ".rs": "rs",
};

/** The language a file is read as, by its extension. */
export function languageOf(path: string): Language | undefined {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? undefined : EXTENSIONS[path.slice(dot)];
}

/** A glob (`*` within a name, `**` across folders, `?` one character) as a test on a workspace path. */
export function matcher(globs: readonly string[]): (path: string) => boolean {
  const res = globs.map((glob) => {
    let source = "";
    for (let at = 0; at < glob.length; at += 1) {
      const char = glob.charAt(at);
      if (char === "*" && glob.charAt(at + 1) === "*") {
        const slash = glob.charAt(at + 2) === "/";
        source += slash ? "(?:.*/)?" : ".*";
        at += slash ? 2 : 1;
      } else if (char === "*") source += "[^/]*";
      else if (char === "?") source += "[^/]";
      else source += char.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
    }
    return new RegExp(`^${source}$`, "u");
  });
  return (path) => res.some((re) => re.test(path));
}

function git(workspace: string): string[] | undefined {
  try {
    const out = execFileSync(
      "git",
      ["-c", "core.quotepath=off", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd: workspace,
        timeout: 15000,
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
    ).toString("utf8");
    return [...new Set(out.split("\0").filter(Boolean))];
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
  /** Files that are nodes of the graph, sorted. */
  readonly files: readonly string[];
  /** Whether the listing stopped at `maxFiles`. */
  readonly capped: boolean;
  /** The `go.mod` files, which say what the Go packages are called. */
  readonly goMods: readonly string[];
}

/** The workspace's source files in the enabled languages, after the include and exclude globs. */
export function list(workspace: string, config: Configuration): Listing {
  const excluded = matcher(config.exclude);
  const included = config.include.length === 0 ? () => true : matcher(config.include);
  const all = git(workspace) ?? walk(workspace, excluded);
  const files = all
    .filter((path) => {
      const language = languageOf(path);
      return (
        language !== undefined &&
        config.languages.includes(language) &&
        !excluded(path) &&
        included(path)
      );
    })
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    files: files.slice(0, config.maxFiles),
    capped: files.length > config.maxFiles,
    goMods: all.filter(
      (path) => (path === "go.mod" || path.endsWith("/go.mod")) && !excluded(path),
    ),
  };
}

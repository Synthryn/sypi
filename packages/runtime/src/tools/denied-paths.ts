import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { globToRegExp } from "./glob-pattern.ts";

interface Rule {
  /** A folder (or file) and everything below it, as an absolute path and, when it exists, its physical path. */
  readonly folder?: readonly string[];
  /** A glob over absolute paths (an absolute or `~` entry) or over paths relative to `base` (a relative entry). */
  readonly glob?: { readonly expression: RegExp; readonly base?: string };
}

let rules: readonly Rule[] = [];

/** Why a denied path is refused; the model reads this as the whole answer. */
export const DENIED_PATH_REASON =
  "this path is on the permissions.deniedPaths list, so it cannot be read or changed";

const GLOB_CHARACTERS = /[*?[{]/u;

// macOS and Windows volumes are case-insensitive by default, so `SECRETS/KEY.PEM` is the same file as
// `secrets/key.pem`. Compare folded there, even on a case-sensitive volume (over-refusing is the safe error).
const FOLD = process.platform === "darwin" || process.platform === "win32";
const fold = (path: string): string => (FOLD ? path.toLowerCase() : path);

const within = (parent: string, child: string): boolean => {
  const path = relative(fold(parent), fold(child));
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
};

/** The path with every link resolved; a part that does not exist yet keeps its name below the deepest one that does. */
function physical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(physical(parent), basename(path));
  }
}

const caseless = (expression: RegExp): RegExp =>
  FOLD ? new RegExp(expression.source, `${expression.flags}i`) : expression;

const compile = (entry: string, workspace: string): Rule => {
  const bare = !isAbsolute(entry) && !entry.startsWith("~") && !entry.includes("/");
  const expanded =
    entry === "~" ? homedir() : entry.startsWith("~/") ? join(homedir(), entry.slice(2)) : entry;
  const absolute = isAbsolute(expanded);
  if (GLOB_CHARACTERS.test(expanded))
    return {
      glob: {
        expression: caseless(globToRegExp(absolute ? expanded : expanded.replace(/^\.\//u, ""))),
        ...(absolute ? {} : { base: physical(workspace) }),
      },
    };
  const path = resolve(workspace, expanded);
  return {
    folder: [...new Set([path, physical(path)])],
    // A bare name (`.env`) is also that name at any depth, like the glob tool.
    ...(bare
      ? { glob: { expression: caseless(globToRegExp(expanded)), base: physical(workspace) } }
      : {}),
  };
};

/**
 * Installs the folders and globs the runtime must never read or change; set once at start. Relative
 * entries mean the workspace; `~` is the home folder.
 */
export function setDeniedPaths(entries: readonly string[], workspace: string): void {
  rules = Object.freeze(entries.map((entry) => compile(entry, workspace)));
}

/**
 * Whether an absolute path is on the list. A glob entry also covers everything below what it
 * matches; links are resolved first, so a link into a denied folder is denied too.
 */
export function isDeniedPath(path: string): boolean {
  if (rules.length === 0) return false;
  const candidates = [...new Set([path, physical(path)])];
  return candidates.some((candidate) =>
    rules.some((rule) => {
      if (rule.folder?.some((folder) => within(folder, candidate))) return true;
      if (!rule.glob) return false;
      const { expression, base } = rule.glob;
      const target =
        base === undefined ? candidate : within(base, candidate) ? relative(base, candidate) : "";
      const parts = target.split("/");
      // A match on any ancestor denies what is below it.
      return parts.some((_, index) => expression.test(parts.slice(0, index + 1).join("/")));
    }),
  );
}

/** The plain folder and file entries (absolute and physical forms); glob entries cannot be handed to an OS sandbox. */
export function deniedFolders(): string[] {
  return [...new Set(rules.flatMap((rule) => rule.folder ?? []))];
}

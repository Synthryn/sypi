import { execFileSync, type ExecFileSyncOptions } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  lstatSync,
  statSync,
  writeSync,
  type Dirent,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { realPath } from "../../../protocol/src/real-path.ts";
import type { SandboxHost } from "./sandbox.ts";

/** What of a repository a sandboxed command may write, and what git would later run. */
/**
 * Names inside a git directory that git runs as programs (hooks, or config such as core.fsmonitor
 * and core.pager) or that say which repository git is looking at (`commondir`, `gitdir`).
 */
export const WORKTREE_CONFIG = "config.worktree";
const GIT_EXEC_VECTORS = ["hooks", "config", WORKTREE_CONFIG, "commondir", "gitdir"];

export interface GitAccess {
  /** The repository's git directories, parents first: git must write here (index, objects, refs). */
  readonly writable: string[];
  /** What inside them (and the `.git` file itself) stays read-only because git later runs it unsandboxed. */
  readonly readOnly: string[];
  /** Directories that cannot be renamed or replaced, so a read-only name inside cannot be swapped out with its parent. */
  readonly pinned: string[];
  /** Directories git runs hooks from that must exist so they can be bound read-only. */
  readonly ensure: string[];
  /** Included config files a command could create or write. */
  readonly included: string[];
  /** Included config files named by a link a command could replace. */
  readonly linked: string[];
  /** The working folder and the common git directory, when there is a repository git opens. */
  readonly home?: { readonly root: string; readonly common: string };
}

export const below = (path: string, folder: string) =>
  path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

export const unique = (paths: string[]) => [...new Set(paths)];

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Git's own folders in a git directory: large, or read-only already, and rarely a submodule's parent. */
const GIT_FOLDERS = new Set([
  "objects",
  "refs",
  "logs",
  "lfs",
  "annex",
  "rr-cache",
  "hooks",
  "modules",
  "worktrees",
]);

export const hasCode = (error: unknown, ...codes: string[]) =>
  codes.includes((error as NodeJS.ErrnoException).code ?? "");

/** The command was not started, because the sandbox could not protect what it must. */
export class SandboxRefused extends Error {}

/**
 * What a folder holds; nothing when it has just gone. Without search permission its entries would
 * look missing instead of failing, so that is asked for as well.
 */
function entriesOf(folder: string): Dirent[] {
  try {
    accessSync(folder, constants.R_OK | constants.X_OK);
    return readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}

/** The submodules `<dir>/config` names. A sandboxed command cannot write that file. */
function submoduleNames(dir: string): string[] {
  let text: string;
  try {
    text = readFileSync(join(dir, "config"), "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
  return [...text.matchAll(/^\s*\[submodule\s+"((?:[^"\\]|\\.)*)"\]/gimu)].map((match) =>
    (match[1] ?? "").replaceAll(/\\(.)/gu, "$1"),
  );
}

/** The working folder a submodule's own config names; a sandboxed command cannot write that file. */
function submoduleTree(module: string): string | undefined {
  for (const name of [WORKTREE_CONFIG, "config"]) {
    let text: string;
    try {
      text = readFileSync(join(module, name), "utf8");
    } catch (error) {
      if (hasCode(error, "ENOENT")) continue;
      throw error;
    }
    const path = [...text.matchAll(/^\s*worktree\s*=\s*"?(.+?)"?\s*$/gimu)].at(-1)?.[1];
    if (path !== undefined) return resolve(module, path);
  }
  return undefined;
}

/** A folder reached without following a link. */
function isPlainFolder(path: string): boolean {
  try {
    return realPath(path) === path && statSync(path).isDirectory();
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return false;
    throw error;
  }
}

/**
 * Submodule git directories under `<dir>/modules` (a name may contain slashes): those the config
 * names, and any other folder with a `HEAD` or `config` file, as one no longer in use can come back.
 * The search goes on below one, since either file may have been planted in `vendor` to hide
 * `vendor/lib`. Links are not followed: git makes none here, and one could name any folder.
 * `parents` lead to one. Other folders are left out: git must be able to remove `rebase-merge`.
 */
function submoduleGitDirs(dir: string, depth = 0): { dirs: string[]; parents: string[] } {
  const modules = join(dir, "modules");
  if (depth > 4 || !lstatSync(modules, { throwIfNoEntry: false })?.isDirectory())
    return { dirs: [], parents: [] };
  const dirs = new Set<string>();
  const parents = new Set([modules]);
  const add = (child: string) => {
    if (dirs.has(child)) return;
    dirs.add(child);
    for (let up = dirname(child); below(up, modules); up = dirname(up)) parents.add(up);
    const nested = submoduleGitDirs(child, depth + 1);
    for (const one of nested.dirs) dirs.add(one);
    for (const one of nested.parents) parents.add(one);
  };
  for (const name of submoduleNames(dir)) {
    const child = join(modules, name);
    if (below(child, modules) && isPlainFolder(child)) add(child);
  }
  const walk = (folder: string, level: number, inside: boolean) => {
    for (const entry of entriesOf(folder)) {
      if (!entry.isDirectory()) continue;
      const child = join(folder, entry.name);
      const files = entriesOf(child).filter((one) => !one.isDirectory());
      const has = (name: string) => files.some((one) => one.name === name);
      const own = inside && GIT_FOLDERS.has(entry.name);
      // `logs` has a HEAD of its own.
      const module = has("config") || (!own && has("HEAD"));
      if (own && !module) continue;
      if (module) add(child);
      if (level < 4) walk(child, level + 1, module);
    }
  };
  walk(modules, 0, false);
  return { dirs: [...dirs], parents: [...parents] };
}

const GIT_MS = 5_000;

/**
 * What `git config` prints; nothing when it has no answer. When git hangs the command is refused:
 * without the answer a file git later runs could be left writable.
 */
function gitConfig(
  args: readonly string[],
  options: Pick<ExecFileSyncOptions, "cwd" | "env">,
): string | undefined {
  try {
    return execFileSync("git", ["config", ...args], {
      ...options,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GIT_MS,
      killSignal: "SIGKILL",
    });
  } catch (error) {
    if (!hasCode(error, "ETIMEDOUT")) return undefined;
    throw new SandboxRefused(
      `The command was not run: git did not answer within ${GIT_MS / 1000} seconds, so the sandbox cannot tell which files to protect. Try again.`,
      { cause: error },
    );
  }
}

/** The `core.hooksPath` git itself resolves for `root` (includes, comments, global config), relative to `base`. */
function hooksPath(root: string, base: string): string | undefined {
  const value = gitConfig(["--type=path", "--get", "core.hooksPath"], { cwd: root })?.trim();
  return value ? resolve(base, value) : undefined;
}

/** `path` with its links followed as far as it exists. */
function settled(path: string, on: SandboxHost): string {
  if (on.exists(path)) return on.real(path);
  const parent = dirname(path);
  return parent === path ? path : join(settled(parent, on), basename(path));
}

/**
 * The files git config takes in by `include` and `includeIf`, from `configs` and the person's own,
 * following each to the next. A condition can start to hold, and a missing file can be created, so
 * all of them count: git runs what such a file says.
 */
function includedFiles(configs: readonly string[], on: SandboxHost): string[] {
  const found = new Set<string>();
  const queue = [
    ...configs,
    join(on.home, ".gitconfig"),
    join(on.home, ".config", "git", "config"),
    process.env["GIT_CONFIG_GLOBAL"],
    process.env["GIT_CONFIG_SYSTEM"],
    "/etc/gitconfig",
  ];
  // shortcut: 100 included files, far above a real setup.
  for (let i = 0; i < queue.length && found.size < 100; i++) {
    const file = queue[i];
    try {
      if (file === undefined || !/include/iu.test(readFileSync(file, "utf8"))) continue;
    } catch {
      // Missing or unreadable to git as well.
      continue;
    }
    const listed = gitConfig(
      ["--file", file, "--type=path", "-z", "--get-regexp", "^include.*\\.path$"],
      { env: { ...process.env, HOME: on.home } },
    );
    for (const entry of listed?.split("\0") ?? []) {
      const at = entry.indexOf("\n");
      if (at < 0) continue;
      const path = resolve(dirname(file), entry.slice(at + 1));
      if (found.has(path)) continue;
      found.add(path);
      queue.push(path);
    }
  }
  return [...found];
}

/**
 * Has git leave out `path`, an empty file made to stand in for a missing include, so that nobody
 * commits it by accident. A command can write git's `info` folder, so no link there is followed.
 */
export function excludeFromGit(path: string, home: NonNullable<GitAccess["home"]>): void {
  if (!below(path, home.root) || /[\r\n]/u.test(path)) return;
  const line = `/${relative(home.root, path).replaceAll(/[\\*?[\] ]/gu, "\\$&")}`;
  const info = join(home.common, "info");
  let file: number | undefined;
  try {
    const found = lstatSync(info, { throwIfNoEntry: false });
    if (found === undefined) mkdirSync(info);
    else if (!found.isDirectory()) return;
    const { O_RDWR, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = constants;
    file = openSync(
      join(info, "exclude"),
      O_RDWR | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK,
      0o644,
    );
    if (!fstatSync(file).isFile()) return;
    const text = readFileSync(file, "utf8");
    if (text.split("\n").includes(line)) return;
    const start = text === "" || text.endsWith("\n") ? "" : "\n";
    writeSync(file, `${start}# Empty, made by SyPi's sandbox for a git include:\n${line}\n`);
  } catch (error) {
    if (!hasCode(error, "EACCES", "EPERM", "EROFS", "ELOOP")) throw error;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/**
 * The git directories of the repository that holds `root` (the root itself or a parent, as for a
 * subfolder workspace or an isolated worktree), found by reading `.git` rather than running git.
 */
export function gitAccess(root: string, on: SandboxHost, areas: readonly string[]): GitAccess {
  const writable: string[] = [];
  const readOnly: string[] = [];
  const pinned: string[] = [];
  const ensure: string[] = [];
  const included: string[] = [];
  const linked: string[] = [];
  let home: GitAccess["home"];
  let opens = true;
  for (let dir = root; ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (on.exists(dotGit)) {
      try {
        let gitDir = dotGit;
        const isPointer = !statSync(dotGit).isDirectory();
        if (isPointer) {
          // It says where git looks. This comes first: a command that breaks the repository
          // (by renaming its HEAD) must not make the pointer writable for the next one.
          readOnly.push(on.real(dotGit));
          const pointer = /^gitdir:\s*(.+?)\s*$/mu.exec(readFileSync(dotGit, "utf8"))?.[1];
          if (pointer === undefined) break;
          gitDir = resolve(dir, pointer);
        }
        let common = gitDir;
        // Only a linked worktree has a `commondir`; one inside a plain `.git` folder was planted.
        if (isPointer)
          try {
            common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
          } catch {
            // A submodule: the git directory is the common directory.
          }
        const real = (one: string) => (on.exists(one) ? on.real(one) : undefined);
        // A planted pointer or link must not open a folder that is no repository. One that only
        // lost its HEAD keeps its protection: the next command could restore it.
        opens = [join(gitDir, "HEAD"), join(common, "HEAD"), join(common, "objects")].every(
          (path) => on.exists(path),
        );
        opens ||= lstatSync(dotGit).isDirectory();
        const realCommon = real(common);
        const realGit = real(gitDir);
        const protect = (found: string) => {
          writable.push(found);
          readOnly.push(...GIT_EXEC_VECTORS.map((name) => join(found, name)));
          pinned.push(found);
        };
        // Git runs a linked worktree's git directory later, from the user's shell or the host's
        // sweep: its `commondir`, `gitdir` and config must not be repointed.
        const protectWorktrees = (repository: string) => {
          const worktrees = join(repository, "worktrees");
          if (!isDirectory(worktrees)) return;
          pinned.push(worktrees);
          for (const { name: id } of entriesOf(worktrees)) {
            const folder = join(worktrees, id);
            if (!isDirectory(folder)) continue;
            // Fails for a folder made unreadable, whose files would look missing below.
            entriesOf(folder);
            pinned.push(folder);
            readOnly.push(...["commondir", "gitdir", WORKTREE_CONFIG].map((n) => join(folder, n)));
            // Beside a SyPi child's worktree: names the checkout its changes are applied to.
            try {
              const pointer = readFileSync(join(folder, "gitdir"), "utf8").trim();
              readOnly.push(`${dirname(pointer)}.checkout`);
            } catch {
              // A worktree without a pointer has no folder to name.
            }
          }
        };
        if (realCommon !== undefined) {
          // Without search permission everything below looks missing instead of failing.
          readdirSync(realCommon);
          accessSync(realCommon, constants.X_OK);
          protect(realCommon);
          home = { root: on.real(dir), common: realCommon };
          const modules = submoduleGitDirs(realCommon);
          ensure.push(...[realCommon, ...modules.dirs].map((one) => join(one, "hooks")));
          for (const parent of modules.parents) {
            writable.push(parent);
            pinned.push(parent);
          }
          for (const module of modules.dirs) protect(module);
          for (const module of [realCommon, ...modules.dirs]) protectWorktrees(module);
          for (const module of modules.dirs) {
            const tree = submoduleTree(module);
            // Outside the workspace it is not writable, and pinning it would make it so.
            if (tree === undefined || !below(tree, on.real(root)) || !isPlainFolder(tree)) continue;
            readOnly.push(join(tree, ".git"));
            pinned.push(tree);
          }
          // Renaming the folder that holds a worktree's git directory would swap it just as well.
          if (realGit !== undefined && realGit !== realCommon)
            writable.push(join(realCommon, "worktrees"));
        }
        if (realGit !== undefined && realGit !== realCommon) protect(realGit);
        // A hooks folder configured inside a writable area is run by git just like `.git/hooks`.
        const inside = [...areas, ...writable];
        const path = hooksPath(root, dir);
        const at = path === undefined ? undefined : (real(path) ?? path);
        if (at !== undefined && inside.some((area) => at === area || at.startsWith(area + sep)))
          readOnly.push(at);
      } catch (error) {
        if (error instanceof SandboxRefused) throw error;
        // A command can make a git folder unreadable (by its permissions, or a path too long to
        // open), and the next one undo that. Only a repository that is gone needs no protection.
        if (!hasCode(error, "ENOENT"))
          throw new SandboxRefused(
            `The command was not run: SyPi cannot read all of the git folder of ${dir}, so the sandbox cannot protect it (${(error as Error).message.slice(0, 200)}). Make the folder readable, then try again.`,
            { cause: error },
          );
      }
      break;
    }
    if (dirname(dir) === dir) break;
  }
  // Outside the loop: the person's own config can include a workspace file with no repository here.
  const inside = [...areas, ...writable];
  const configs = readOnly.filter((one) => ["config", WORKTREE_CONFIG].includes(basename(one)));
  for (const file of includedFiles(configs, on)) {
    // The link and what it leads to: replacing either changes what git reads.
    const at = settled(file, on);
    if (inside.some((area) => at === area || below(at, area))) included.push(at);
    const link = join(settled(dirname(file), on), basename(file));
    if (link !== at && inside.some((area) => below(link, area))) linked.push(link);
  }
  const already = opens ? [] : areas;
  const kept = (paths: string[]) =>
    unique(opens ? paths : paths.filter((path) => already.some((folder) => below(path, folder))));
  return {
    writable: opens ? unique(writable).toSorted((a, b) => a.length - b.length) : [],
    readOnly: kept([...readOnly, ...included]),
    included: kept(included),
    linked: kept(linked),
    pinned: kept(pinned),
    ensure: kept(ensure),
    ...(opens && home ? { home } : {}),
  };
}

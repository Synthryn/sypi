import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { deniedFolders } from "../tools/denied-paths.ts";

/**
 * `workspace`: commands read broadly but write only in the workspace, temp dirs and cache dirs.
 * `readonly`: the same without the workspace and git directories. `auto`: `workspace` where the
 * platform tool exists, otherwise commands run unsandboxed.
 */
export type SandboxMode = "off" | "workspace" | "readonly" | "auto";

/** `block`: sandboxed commands get no network. */
export type SandboxNetwork = "allow" | "block";

export interface SandboxHost {
  readonly platform: NodeJS.Platform;
  /** The resolved path of a platform tool, or undefined when it is not installed. */
  readonly tool: (name: string) => string | undefined;
  readonly home: string;
  readonly tmp: string;
  readonly exists: (path: string) => boolean;
  readonly real: (path: string) => string;
  readonly mkdir: (path: string) => void;
  /** Creates an empty file; an existing path is an error. */
  readonly create: (path: string) => void;
}

const MAC_TOOL = "/usr/bin/sandbox-exec";

export const systemHost: SandboxHost = {
  platform: process.platform,
  tool(name) {
    const candidates =
      name === "sandbox-exec"
        ? [MAC_TOOL]
        : (process.env["PATH"] ?? "")
            .split(delimiter)
            .filter((dir) => dir.startsWith("/"))
            .map((dir) => join(dir, name));
    for (const candidate of candidates) {
      try {
        return realpathSync(candidate);
      } catch {
        // Not installed here.
      }
    }
    return undefined;
  },
  home: homedir(),
  tmp: tmpdir(),
  exists: existsSync,
  real: realpathSync,
  mkdir: (path) => void mkdirSync(path, { recursive: true }),
  create: (path) => closeSync(openSync(path, "wx")),
};

let mode: SandboxMode = "off";
let network: SandboxNetwork = "allow";
let host: SandboxHost = systemHost;

/** Installs the process-wide sandbox mode and network policy; `via` replaces the platform lookup (tests). */
export function setSandbox(
  next: SandboxMode,
  via: SandboxHost = systemHost,
  net: SandboxNetwork = "allow",
): void {
  mode = next;
  host = via;
  network = net;
}

function toolName(on: SandboxHost): "sandbox-exec" | "bwrap" | undefined {
  return on.platform === "darwin" ? "sandbox-exec" : on.platform === "linux" ? "bwrap" : undefined;
}

/** Why commands cannot run while the sandbox is on; undefined when they can (and for `auto`, which runs unsandboxed instead). */
export function sandboxRefusal(
  current: SandboxMode = mode,
  on: SandboxHost = host,
): string | undefined {
  if (current === "off" || current === "auto") return undefined;
  const name = toolName(on);
  if (name === undefined)
    return `The command sandbox (runtime.sandbox "${current}") is not supported on ${on.platform}, so commands are refused. Set runtime.sandbox to "off" or "auto" to run them unsandboxed.`;
  if (on.tool(name) === undefined)
    return `The command sandbox (runtime.sandbox "${current}") needs ${name}, which is not installed, so commands are refused. ${
      name === "bwrap"
        ? "Install bubblewrap (for example `apt install bubblewrap`)"
        : "Restore /usr/bin/sandbox-exec"
    }, or set runtime.sandbox to "off" or "auto" to run them unsandboxed.`;
  return undefined;
}

/**
 * Folders a sandboxed command may write besides the workspace: temp dirs and the caches package
 * managers and compilers keep in the home folder. Only existing ones are returned.
 */
function writableFolders(root: string, on: SandboxHost = host, withRoot: boolean = true): string[] {
  const wanted = [
    ...(withRoot ? [root] : []),
    on.tmp,
    "/tmp",
    "/var/tmp",
    ...(on.platform === "darwin" ? ["/private/var/folders"] : []),
    join(on.home, ".cache"),
    join(on.home, ".npm"),
    ...(on.platform === "darwin" ? [join(on.home, "Library", "Caches")] : []),
  ];
  return [...new Set(wanted.filter((path) => on.exists(path)).map((path) => on.real(path)))];
}

/**
 * Names inside a git directory that git runs as programs (hooks, or config such as core.fsmonitor
 * and core.pager) or that say which repository git is looking at (`commondir`, `gitdir`).
 */
const WORKTREE_CONFIG = "config.worktree";
const GIT_EXEC_VECTORS = ["hooks", "config", WORKTREE_CONFIG, "commondir", "gitdir"];

interface GitAccess {
  /** The repository's git directories, parents first: git must write here (index, objects, refs). */
  readonly writable: string[];
  /** What inside them (and the `.git` file itself) stays read-only because git later runs it unsandboxed. */
  readonly readOnly: string[];
  /** Directories that cannot be renamed or replaced, so a read-only name inside cannot be swapped out with its parent. */
  readonly pinned: string[];
  /** Directories git runs hooks from that must exist so they can be bound read-only. */
  readonly ensure: string[];
}

const unique = (paths: string[]) => [...new Set(paths)];

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Submodule git directories under `<dir>/modules` (a name may contain slashes), found by their `HEAD`. */
function submoduleGitDirs(
  dir: string,
  on: SandboxHost,
  depth = 0,
): { dirs: string[]; parents: string[] } {
  const found = { dirs: [] as string[], parents: [] as string[] };
  const modules = join(dir, "modules");
  if (depth > 4 || !isDirectory(modules)) return found;
  found.parents.push(modules);
  const walk = (folder: string, level: number) => {
    for (const name of readdirSync(folder)) {
      const child = join(folder, name);
      if (!isDirectory(child)) continue;
      if (on.exists(join(child, "HEAD"))) {
        found.dirs.push(child);
        const nested = submoduleGitDirs(child, on, depth + 1);
        found.dirs.push(...nested.dirs);
        found.parents.push(...nested.parents);
      } else if (level < 4) {
        found.parents.push(child);
        walk(child, level + 1);
      }
    }
  };
  walk(modules, 0);
  return found;
}

/** The `core.hooksPath` git itself resolves for `root` (includes, comments, global config), relative to `base`. */
function hooksPath(root: string, base: string): string | undefined {
  try {
    const value = execFileSync("git", ["config", "--type=path", "--get", "core.hooksPath"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value === "" ? undefined : resolve(base, value);
  } catch {
    return undefined;
  }
}

/**
 * The git directories of the repository that holds `root` (the root itself or a parent, as for a
 * subfolder workspace or an isolated worktree), found by reading `.git` rather than running git.
 */
function gitAccess(root: string, on: SandboxHost = host): GitAccess {
  const writable: string[] = [];
  const readOnly: string[] = [];
  const pinned: string[] = [];
  const ensure: string[] = [];
  for (let dir = root; ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (on.exists(dotGit)) {
      try {
        let gitDir = dotGit;
        const linked = !statSync(dotGit).isDirectory();
        if (linked) {
          const pointer = /^gitdir:\s*(.+?)\s*$/mu.exec(readFileSync(dotGit, "utf8"))?.[1];
          if (pointer === undefined) break;
          gitDir = resolve(dir, pointer);
        }
        let common = gitDir;
        try {
          common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
        } catch {
          // Not a linked worktree: the git directory is the common directory.
        }
        const real = (one: string) => (on.exists(one) ? on.real(one) : undefined);
        const realCommon = real(common);
        const realGit = real(gitDir);
        const protect = (found: string) => {
          writable.push(found);
          readOnly.push(...GIT_EXEC_VECTORS.map((name) => join(found, name)));
          pinned.push(found);
        };
        if (realCommon !== undefined) {
          protect(realCommon);
          ensure.push(join(realCommon, "hooks"));
          const modules = submoduleGitDirs(realCommon, on);
          for (const parent of modules.parents) {
            writable.push(parent);
            pinned.push(parent);
          }
          for (const module of modules.dirs) protect(module);
          const worktrees = join(realCommon, "worktrees");
          if (realGit !== undefined && realGit !== realCommon) {
            // Renaming the folder that holds a worktree's git directory would swap it just as well.
            writable.push(worktrees);
          }
          // Every other linked worktree's git directory is run by git later, from the user's
          // shell or the host's sweep: its `commondir`, `gitdir` and config must not be repointed.
          if (isDirectory(worktrees)) {
            pinned.push(worktrees);
            for (const id of readdirSync(worktrees)) {
              const folder = join(worktrees, id);
              if (!isDirectory(folder)) continue;
              pinned.push(folder);
              readOnly.push(
                ...["commondir", "gitdir", WORKTREE_CONFIG].map((n) => join(folder, n)),
              );
              // Beside a SyPi child's worktree: names the checkout its changes are applied to.
              try {
                const pointer = readFileSync(join(folder, "gitdir"), "utf8").trim();
                readOnly.push(`${dirname(pointer)}.checkout`);
              } catch {
                // A worktree without a pointer has no folder to name.
              }
            }
          }
        }
        if (realGit !== undefined && realGit !== realCommon) protect(realGit);
        // A linked worktree's `.git` file says where git looks: keep it from being repointed.
        if (linked) readOnly.push(on.real(dotGit));
        // A hooks folder configured inside a writable area is run by git just like `.git/hooks`.
        const inside = [on.real(root), ...writable];
        const path = hooksPath(root, dir);
        const at = path === undefined ? undefined : (real(path) ?? path);
        if (at !== undefined && inside.some((area) => at === area || at.startsWith(area + sep)))
          readOnly.push(at);
      } catch {
        // An unreadable .git leaves git unusable rather than the sandbox weaker.
      }
      break;
    }
    if (dirname(dir) === dir) break;
  }
  return {
    writable: unique(writable).toSorted((a, b) => a.length - b.length),
    readOnly: unique(readOnly),
    pinned: unique(pinned),
    ensure: unique(ensure),
  };
}

/** Plain denied-path entries that exist, as real paths; a path under the home folder reads as itself. */
function hiddenPaths(on: SandboxHost): string[] {
  return [
    ...new Set(
      deniedFolders()
        .filter((path) => isAbsolute(path) && on.exists(path))
        .map((path) => on.real(path)),
    ),
  ];
}

export interface SandboxRules {
  /** Writable folders (the workspace, temp and cache folders, git directories). */
  readonly folders: readonly string[];
  /** Paths below `folders` that stay read-only. */
  readonly readOnly?: readonly string[];
  /** Paths (the folders themselves, not their contents) that cannot be renamed or removed. */
  readonly pinned?: readonly string[];
  /** Paths that can be neither read nor written. */
  readonly hidden?: readonly string[];
  /** No network for the command. */
  readonly blockNetwork?: boolean;
}

const quoted = (path: string) => `"${path.replace(/[\\"]/gu, "\\$&")}"`;
const subpaths = (paths: readonly string[]) =>
  paths.map((path) => `(subpath ${quoted(path)})`).join(" ");

/**
 * The Seatbelt profile: everything allowed except writes outside `folders`. Later rules win, so
 * the read-only, pinned and hidden paths are denied after the allow. A pinned path is denied by
 * name only, since Seatbelt checks the named paths of a rename. Apple events are denied so a
 * command cannot ask another process to write for it.
 */
export function seatbeltProfile(
  folders: readonly string[],
  rules: Omit<SandboxRules, "folders"> = {},
): string {
  const { readOnly = [], pinned = [], hidden = [], blockNetwork = false } = rules;
  return [
    "(version 1)",
    "(allow default)",
    "(deny appleevent-send)",
    ...(blockNetwork ? ["(deny network*)"] : []),
    "(deny file-write*)",
    `(allow file-write* ${subpaths(folders)}` +
      ` (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper")` +
      ` (regex #"^/dev/fd/")` +
      ` (regex #"^/dev/ttys[0-9]+$"))`,
    ...(readOnly.length > 0 ? [`(deny file-write* ${subpaths(readOnly)})`] : []),
    ...pinned.map((path) => `(deny file-write* (literal ${quoted(path)}))`),
    ...(hidden.length > 0 ? [`(deny file-read* file-write* ${subpaths(hidden)})`] : []),
  ].join("\n");
}

/**
 * The bubblewrap arguments: the whole filesystem read-only, `folders` writable, then read-only
 * binds over `readOnly`, and over `hidden` a read-only tmpfs with mode 000 (folder) or an
 * empty read-only file (reads give nothing, writes fail). Mounts apply in order,
 * so the later ones win. Paths that do not exist cannot be bound and are left out by the caller.
 */
export function bwrapArguments(
  folders: readonly string[],
  cwd: string,
  rules: Omit<SandboxRules, "folders"> & { readonly isFolder?: (path: string) => boolean } = {},
): string[] {
  const { readOnly = [], hidden = [], isFolder = () => true, blockNetwork = false } = rules;
  return [
    "--ro-bind",
    "/",
    "/",
    "--dev-bind",
    "/dev",
    "/dev",
    "--proc",
    "/proc",
    ...folders.flatMap((path) => ["--bind", path, path]),
    ...readOnly.flatMap((path) => ["--ro-bind", path, path]),
    ...hidden.flatMap((path) =>
      isFolder(path)
        ? ["--perms", "0000", "--tmpfs", path, "--remount-ro", path]
        : ["--ro-bind", "/dev/null", path],
    ),
    ...(blockNetwork ? ["--unshare-net"] : []),
    "--new-session",
    "--die-with-parent",
    "--chdir",
    cwd,
    "--",
  ];
}

export interface SandboxedCommand {
  readonly executable: string;
  readonly argv: readonly string[];
}

/** A mount point cannot be renamed. Parents go first: a later bind covers the mounts below it. */
const mountedPins = (pinned: readonly string[]) => pinned.toSorted((a, b) => a.length - b.length);

/** Where this user may not write, a sandboxed command cannot create the file either. */
function createUnlessReadOnly(path: string, on: SandboxHost): void {
  try {
    on.create(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM" && code !== "EROFS") throw error;
  }
}

/**
 * The command wrapped for the sandbox, with `root` (the workspace, or an isolated copy) as the
 * writable root. Unchanged when the mode is off; callers check `sandboxRefusal` first.
 */
export function sandboxed(
  command: SandboxedCommand & { readonly cwd: string },
  root: string,
  current: SandboxMode = mode,
  on: SandboxHost = host,
  net: SandboxNetwork = network,
): SandboxedCommand {
  const name = toolName(on);
  const tool = current === "off" || name === undefined ? undefined : on.tool(name);
  if (tool === undefined) {
    if (current === "off" || current === "auto") return command;
    throw new Error(sandboxRefusal(current, on));
  }
  const readonly = current === "readonly";
  const git = readonly ? undefined : gitAccess(root, on);
  const folders = [...new Set([...writableFolders(root, on, !readonly), ...(git?.writable ?? [])])];
  const hidden = hiddenPaths(on);
  const blockNetwork = net === "block";
  if (name === "bwrap") {
    for (const hooks of git?.ensure ?? []) if (!on.exists(hooks)) on.mkdir(hooks);
    // An empty one changes nothing for git, and only an existing path can be bound read-only.
    for (const path of git?.readOnly ?? [])
      if (basename(path) === WORKTREE_CONFIG && !on.exists(path)) createUnlessReadOnly(path, on);
  }
  const prefix =
    name === "sandbox-exec"
      ? [
          "-p",
          seatbeltProfile(folders, {
            readOnly: git?.readOnly ?? [],
            pinned: git?.pinned ?? [],
            hidden,
            blockNetwork,
          }),
        ]
      : bwrapArguments([...folders, ...mountedPins(git?.pinned ?? [])], command.cwd, {
          readOnly: (git?.readOnly ?? []).filter((path) => on.exists(path)),
          hidden,
          blockNetwork,
          isFolder: (path) => statSync(path).isDirectory(),
        });
  return { executable: tool, argv: [...prefix, command.executable, ...command.argv] };
}

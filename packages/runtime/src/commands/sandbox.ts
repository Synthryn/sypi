import { execFileSync, spawnSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  lstatSync,
  statSync,
  type Dirent,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { deniedFolders } from "../tools/denied-paths.ts";
import { nonInteractiveEnvironment } from "./command-env.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/**
 * `workspace`: commands read broadly but write only in the workspace, temp dirs and cache dirs.
 * `readonly`: the same without the workspace and git directories. `auto`: `workspace` where the
 * platform tool works, otherwise commands run unsandboxed (refused when the network is blocked).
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
  readonly isFolder: (path: string) => boolean;
  /** Runs the sandbox tool once; why it could not, or undefined when it worked. */
  readonly probe: (tool: string, argv: readonly string[]) => string | undefined;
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
        return realPath(candidate);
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
  isFolder: (path) => statSync(path).isDirectory(),
  probe(tool, argv) {
    const run = spawnSync(tool, argv, {
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 5_000,
    });
    if (run.status === 0) return undefined;
    const said = run.stderr?.trim().split("\n")[0];
    return said || run.error?.message || `it exited with ${run.status ?? run.signal}`;
  },
};

let mode: SandboxMode = "off";
let network: SandboxNetwork = "allow";
let host: SandboxHost = systemHost;

export const DEFAULT_SECRET_FOLDERS = ["~/.ssh", "~/.aws", "~/.gnupg"];

export interface SandboxSecrets {
  /** Folders or files no sandboxed command reads; `~` is the home folder. */
  readonly hiddenFolders?: readonly string[];
  /** Keeps `~/.ssh` readable, so git can reach remotes with the user's keys. */
  readonly gitOverSsh?: boolean;
  /** The command deny list: entries naming a whole program make it unrunnable inside bubblewrap. */
  readonly deny?: readonly string[];
}

let secrets: SandboxSecrets = {};
let stateDirectory: string | undefined;
/** Self-test results by tool and network policy; a failure's reason, or undefined. */
const tested = new Map<string, string | undefined>();

/** Installs the process-wide sandbox mode and network policy; `via` replaces the platform lookup (tests). */
export function setSandbox(
  next: SandboxMode,
  via: SandboxHost = systemHost,
  net: SandboxNetwork = "allow",
  kept: SandboxSecrets = {},
): void {
  mode = next;
  host = via;
  network = net;
  secrets = kept;
  tested.clear();
}

/** The runtime's state folder, which holds its access token: hidden from sandboxed commands. */
export function setSandboxStateDirectory(path: string | undefined): void {
  stateDirectory = path;
}

function toolName(on: SandboxHost): "sandbox-exec" | "bwrap" | undefined {
  return on.platform === "darwin" ? "sandbox-exec" : on.platform === "linux" ? "bwrap" : undefined;
}

/** Why the platform sandbox cannot be used here; found by running it, once. */
function unusable(on: SandboxHost, net: SandboxNetwork): string | undefined {
  const name = toolName(on);
  if (name === undefined) return `is not supported on ${on.platform}`;
  const tool = on.tool(name);
  if (tool === undefined) return `needs ${name}, which is not installed`;
  const key = `${tool} ${net}`;
  if (!tested.has(key))
    tested.set(
      key,
      on.probe(
        tool,
        name === "bwrap"
          ? [
              // With a hidden folder, so a bwrap too old for the options that need one fails here.
              ...bwrapArguments([], "/", { blockNetwork: net === "block", hidden: ["/tmp"] }),
              "/bin/true",
            ]
          : ["-p", "(version 1)(allow default)", "/usr/bin/true"],
      ),
    );
  const failure = tested.get(key);
  return failure === undefined ? undefined : `cannot start ${name} here (${failure})`;
}

/** The platform's sandbox program, for a caller that builds its own rules; throws when it cannot run. */
export function platformSandbox(what: string): { name: "sandbox-exec" | "bwrap"; tool: string } {
  const problem = unusable(host, "block");
  const name = toolName(host);
  const tool = name && host.tool(name);
  if (problem !== undefined || name === undefined || tool === undefined)
    throw new Error(`${what} ${problem ?? "is missing"}. ${remedy(host)}`);
  return { name, tool };
}

const remedy = (on: SandboxHost) =>
  on.platform === "linux"
    ? "Install bubblewrap (for example `apt install bubblewrap`) and allow user namespaces"
    : "Restore /usr/bin/sandbox-exec";

/**
 * Why commands cannot run while the sandbox is on; undefined when they can. `auto` runs them
 * unsandboxed instead, unless that would give a command the network the user blocked.
 */
export function sandboxRefusal(
  current: SandboxMode = mode,
  on: SandboxHost = host,
  net: SandboxNetwork = network,
): string | undefined {
  if (current === "off" || (current === "auto" && net !== "block")) return undefined;
  const reason = unusable(on, net);
  if (reason === undefined) return undefined;
  const blocked =
    current === "auto"
      ? ' and runtime.sandboxNetwork is "block", which only a sandbox can keep'
      : "";
  const fix = toolName(on) === undefined ? "Set" : `${remedy(on)}, or set`;
  return `The command sandbox (runtime.sandbox "${current}") ${reason}${blocked}, so commands are refused. ${fix} runtime.sandbox to "off"${current === "auto" ? "" : ' or "auto"'} to run them unsandboxed.`;
}

/** What to tell the user when the runtime starts: commands are refused, or run without a sandbox. */
export function sandboxNotice(
  current: SandboxMode = mode,
  on: SandboxHost = host,
  net: SandboxNetwork = network,
): string | undefined {
  if (current === "off") return undefined;
  const refusal = sandboxRefusal(current, on, net);
  if (refusal !== undefined || current !== "auto") return refusal;
  const reason = unusable(on, net);
  return reason === undefined
    ? undefined
    : `Commands run without a sandbox: runtime.sandbox is "auto", but the sandbox ${reason}.`;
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

const hasCode = (error: unknown, ...codes: string[]) =>
  codes.includes((error as NodeJS.ErrnoException).code ?? "");
const isPermissionError = (error: unknown) => hasCode(error, "EACCES", "EPERM");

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
  let opens = true;
  for (let dir = root; ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (on.exists(dotGit)) {
      try {
        let gitDir = dotGit;
        const linked = !statSync(dotGit).isDirectory();
        if (linked) {
          // It says where git looks. This comes first: a command that breaks the repository
          // (by renaming its HEAD) must not make the pointer writable for the next one.
          readOnly.push(on.real(dotGit));
          const pointer = /^gitdir:\s*(.+?)\s*$/mu.exec(readFileSync(dotGit, "utf8"))?.[1];
          if (pointer === undefined) break;
          gitDir = resolve(dir, pointer);
        }
        let common = gitDir;
        // Only a linked worktree has a `commondir`; one inside a plain `.git` folder was planted.
        if (linked)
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
        const inside = [on.real(root), ...writable];
        const path = hooksPath(root, dir);
        const at = path === undefined ? undefined : (real(path) ?? path);
        if (at !== undefined && inside.some((area) => at === area || at.startsWith(area + sep)))
          readOnly.push(at);
      } catch (error) {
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
  const already = opens ? [] : writableFolders(root, on);
  const kept = (paths: string[]) =>
    unique(opens ? paths : paths.filter((path) => already.some((folder) => below(path, folder))));
  return {
    writable: opens ? unique(writable).toSorted((a, b) => a.length - b.length) : [],
    readOnly: kept(readOnly),
    pinned: kept(pinned),
    ensure: kept(ensure),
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
  /** Secret folders and files: hidden like `hidden`, except for what `shown` and `shownWritable` name below them. */
  readonly concealed?: readonly string[];
  /** Paths below `concealed` that stay readable. */
  readonly shown?: readonly string[];
  /** Paths below `concealed` that stay readable and writable. */
  readonly shownWritable?: readonly string[];
  /** Sockets the command cannot connect to, and folders of them (Seatbelt; bubblewrap hides them). */
  readonly sockets?: readonly string[];
  /** No network for the command. */
  readonly blockNetwork?: boolean;
}

const below = (path: string, folder: string) =>
  path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** Every folder above `path`, nearest first. */
function parentsOf(path: string): string[] {
  const found = [];
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) found.push(dir);
  return [...found, sep];
}

export const quoted = (path: string) => `"${path.replace(/[\\"]/gu, "\\$&")}"`;
const subpaths = (paths: readonly string[]) =>
  paths.map((path) => `(subpath ${quoted(path)})`).join(" ");

/**
 * The Seatbelt profile: everything allowed except writes outside `folders`. Later rules win, so
 * the read-only, pinned and hidden paths are denied after the allow. A pinned path is denied by
 * name only, since Seatbelt checks the named paths of a rename. Apple events and Launch Services
 * are denied so a command cannot have another process, or an app it wrote, act for it outside the
 * sandbox, and so are attaching to a process outside it, running a Shortcut and changing app
 * preferences; the Keychain because `security` reads SyPi's provider keys from it without asking.
 * Cloning a folder checks only the folder named, so those above a secret one cannot be cloned.
 */
export function seatbeltProfile(
  folders: readonly string[],
  rules: Omit<SandboxRules, "folders"> = {},
): string {
  const {
    readOnly = [],
    pinned = [],
    hidden = [],
    concealed = [],
    shown = [],
    shownWritable = [],
    sockets = [],
    blockNetwork = false,
  } = rules;
  const readable = [...shown, ...shownWritable];
  // Resolving a shown path looks up each folder above it.
  const above = unique(
    concealed.flatMap((folder) =>
      readable
        .filter((path) => below(path, folder))
        .flatMap((path) => {
          const parents = [];
          for (let dir = dirname(path); dir === folder || below(dir, folder); dir = dirname(dir))
            parents.push(dir);
          return parents;
        }),
    ),
  );
  const aboveSecret = unique([...concealed, ...hidden].flatMap(parentsOf));
  return [
    "(version 1)",
    "(allow default)",
    "(deny appleevent-send)",
    "(deny lsopen)",
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.siri.VoiceShortcuts.xpc"))',
    "(deny mach-priv-task-port)",
    "(allow mach-priv-task-port (target same-sandbox))",
    "(deny user-preference-write)",
    ...aboveSecret.map((path) => `(deny file-clone (literal ${quoted(path)}))`),
    ...(sockets.length > 0 ? [`(deny network-outbound ${subpaths(sockets)})`] : []),
    ...(blockNetwork ? ["(deny network*)"] : []),
    "(deny file-write*)",
    `(allow file-write* ${subpaths(folders)}` +
      ` (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper")` +
      ` (regex #"^/dev/fd/")` +
      ` (regex #"^/dev/ttys[0-9]+$"))`,
    ...(concealed.length > 0 ? [`(deny file-read* file-write* ${subpaths(concealed)})`] : []),
    ...above.map((path) => `(allow file-read-metadata (literal ${quoted(path)}))`),
    ...(readable.length > 0 ? [`(allow file-read* ${subpaths(readable)})`] : []),
    ...(shownWritable.length > 0 ? [`(allow file-write* ${subpaths(shownWritable)})`] : []),
    // A hidden folder inside a shown one stays hidden.
    ...concealed
      .filter((folder) => readable.some((path) => below(folder, path)))
      .map((folder) => `(deny file-read* file-write* (subpath ${quoted(folder)}))`),
    ...(readOnly.length > 0 ? [`(deny file-write* ${subpaths(readOnly)})`] : []),
    ...pinned.map((path) => `(deny file-write* (literal ${quoted(path)}))`),
    ...(hidden.length > 0 ? [`(deny file-read* file-write* ${subpaths(hidden)})`] : []),
  ].join("\n");
}

/**
 * The bubblewrap arguments: its own process, IPC and user namespaces and an empty /dev/shm; the
 * whole filesystem read-only, `folders` writable, then read-only binds over `readOnly`. Each
 * `concealed` folder becomes an empty tmpfs, with what is shown below it bound back, and each
 * `hidden` path a mode 000 tmpfs or an empty read-only file (reads give nothing, writes fail).
 * Mounts apply in order, so the later ones win. Paths that do not exist cannot be bound and are
 * left out by the caller.
 */
export function bwrapArguments(
  folders: readonly string[],
  cwd: string,
  rules: Omit<SandboxRules, "folders"> & { readonly isFolder?: (path: string) => boolean } = {},
): string[] {
  const { readOnly = [], hidden = [], isFolder = () => true, blockNetwork = false } = rules;
  const { concealed = [], shown = [], shownWritable = [] } = rules;
  const covered = concealed.filter(isFolder);
  const cover = (path: string) => [
    "--perms",
    // Search permission only where something below must be reached.
    [...shown, ...shownWritable].some((one) => below(one, path)) ? "0111" : "0000",
    "--tmpfs",
    path,
  ];
  // Parents before children, so neither a cover nor a bound-back path is buried by the other.
  const layered = [
    ...concealed.map((path) => ({
      path,
      args: isFolder(path) ? cover(path) : ["--ro-bind", "/dev/null", path],
    })),
    ...shownWritable.map((path) => ({ path, args: ["--bind", path, path] })),
    ...shown.map((path) => ({ path, args: ["--ro-bind", path, path] })),
  ].toSorted((a, b) => a.path.length - b.path.length);
  return [
    "--unshare-user-try",
    "--unshare-pid",
    "--unshare-ipc",
    "--ro-bind",
    "/",
    "/",
    "--dev-bind",
    "/dev",
    "/dev",
    "--tmpfs",
    "/dev/shm",
    "--proc",
    "/proc",
    ...folders.flatMap((path) => ["--bind", path, path]),
    ...readOnly.flatMap((path) => ["--ro-bind", path, path]),
    ...layered.flatMap((mount) => mount.args),
    // A path below a hidden folder is already gone, and nothing can be mounted in that folder.
    ...hidden
      .filter((path) => !hidden.some((folder) => below(path, folder)))
      .flatMap((path) =>
        isFolder(path)
          ? ["--perms", "0000", "--tmpfs", path, "--remount-ro", path]
          : ["--ro-bind", "/dev/null", path],
      ),
    ...covered.flatMap((path) => ["--remount-ro", path]),
    ...(blockNetwork ? ["--unshare-net"] : []),
    "--new-session",
    "--die-with-parent",
    "--chdir",
    cwd,
    "--",
  ];
}

/** Parts of SyPi's home that commands run or read: pasted files, skills and installed plugins. */
const SHOWN_HOME = ["scratch", "skills", "bundled-extensions", "ext", "git", "npm"];

/** SyPi's home folders (the override and the default), its state folder and the secret folders. */
function concealedPaths(on: SandboxHost): { concealed: string[]; shown: string[] } {
  const override = process.env["SYPI_HOME"];
  const homes = [
    ...(override !== undefined && isAbsolute(override) ? [override] : []),
    join(on.home, ".sypi"),
  ];
  const ssh = join(on.home, ".ssh");
  const listed = (secrets.hiddenFolders ?? DEFAULT_SECRET_FOLDERS)
    .map((path) => (path === "~" || path.startsWith("~/") ? join(on.home, path.slice(2)) : path))
    .map((path) => resolve(path))
    .filter((path) => secrets.gitOverSsh !== true || path !== ssh);
  const real = (paths: string[]) =>
    unique(paths.filter((path) => on.exists(path)).map((path) => on.real(path)));
  return {
    concealed: real([...homes, ...(stateDirectory ? [stateDirectory] : []), ...listed]),
    shown: real(homes.flatMap((home) => SHOWN_HOME.map((name) => join(home, name)))),
  };
}

/** Sockets, or folders of them, of terminal servers: each runs what it is told in a new window. */
function terminalSockets(on: SandboxHost): string[] {
  const uid = process.getuid?.() ?? "";
  const kitty = process.env["KITTY_LISTEN_ON"];
  return [
    ...["/tmp", process.env["TMUX_TMPDIR"]].map((dir) => dir && join(dir, `tmux-${uid}`)),
    process.env["TMUX"]?.split(",")[0],
    process.env["SCREENDIR"],
    join(on.home, ".screen"),
    join(tmpdir(), ".screen"),
    "/run/screen",
    process.env["ZELLIJ_SOCKET_DIR"],
    join(tmpdir(), `zellij-${uid}`),
    join(on.home, ".local/share/wezterm"),
    kitty?.startsWith("unix:") ? kitty.slice("unix:".length) : undefined,
    join(on.home, "Library/Application Support/rex/server.sock"),
  ].filter((path): path is string => path !== undefined && isAbsolute(path));
}

/**
 * Sockets of services that act outside the sandbox for whoever connects: a container engine mounts
 * any folder, a user service manager or terminal server starts any program, D-Bus reaches the
 * keyring. The ssh agent only signs, so it is hidden with the network alone.
 */
function serviceSockets(on: SandboxHost, blockNetwork: boolean): string[] {
  const uid = process.getuid?.();
  const docker = process.env["DOCKER_HOST"];
  const engine = docker?.startsWith("unix://") ? docker.slice("unix://".length) : undefined;
  const agent = blockNetwork ? process.env["SSH_AUTH_SOCK"] : undefined;
  if (on.platform === "darwin")
    // Seatbelt matches a path whether or not it exists yet, so an engine started later is covered.
    return unique(
      [
        engine,
        agent,
        ...terminalSockets(on),
        "/private/var/run/docker.sock",
        join(on.real(tmpdir()), "podman"),
        ...[
          ".docker/run",
          ".colima",
          ".lima",
          ".orbstack/run",
          ".rd",
          ".local/share/containers/podman",
        ].map((name) => join(on.home, name)),
      ]
        .filter((path): path is string => path !== undefined && isAbsolute(path))
        // The name a socket will have once it exists: /tmp is itself a link.
        .flatMap((path) => {
          const parent = dirname(path);
          const later = on.exists(parent) ? [join(on.real(parent), basename(path))] : [];
          return [path, ...(on.exists(path) ? [on.real(path)] : later)];
        }),
    );
  const named = [
    process.env["XDG_RUNTIME_DIR"],
    uid === undefined ? undefined : `/run/user/${uid}`,
    agent,
    engine,
    ...terminalSockets(on),
    join(on.home, ".docker/run"),
    join(on.home, ".docker/desktop"),
    "/run/docker.sock",
    "/run/containerd/containerd.sock",
    "/run/podman/podman.sock",
    "/run/crio/crio.sock",
    "/run/dbus",
    "/run/systemd/private",
  ];
  return unique(
    named
      .filter((path): path is string => path !== undefined && isAbsolute(path) && on.exists(path))
      .map((path) => on.real(path)),
  );
}

/** One binary that is many programs: covering it would take them all away. */
const MULTICALL = new Set(["busybox", "coreutils", "toybox"]);

/**
 * The files of programs the deny list names outright (`curl`, not `git push`): the command check
 * reads command text, which a script or an interpreter gets around.
 */
function deniedPrograms(on: SandboxHost): string[] {
  const folders = (process.env["PATH"] ?? "")
    .split(delimiter)
    .concat("/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin")
    .filter((folder) => folder.startsWith("/"));
  const names = (secrets.deny ?? [])
    .map((entry) => entry.split("=>")[0]?.trim() ?? "")
    .filter((program) => program !== "" && !/\s/u.test(program));
  const files = names.flatMap((name) =>
    name.startsWith("/") ? [name] : folders.map((folder) => join(folder, name)),
  );
  return unique(
    files
      .filter((path) => on.exists(path))
      .map((path) => on.real(path))
      .filter((path) => !MULTICALL.has(basename(path))),
  );
}

/**
 * git's ssh (the repository's `core.sshCommand` if it has one), saying on failure why the keys are
 * missing. git appends its arguments to the command, so they reach the function.
 */
const HIDDEN_KEY_SSH =
  'sypi_ssh() { c=$(git config core.sshCommand) || c=ssh; eval "$c -o BatchMode=yes \\"\\$@\\"" || { s=$?; echo "The command sandbox hides ~/.ssh. For git over ssh with your keys, set runtime.sandboxGitOverSsh to true and restart." >&2; return $s; }; }; sypi_ssh';

/** The ssh command agent commands start with unless something chose another. */
const PLAIN_SSH = nonInteractiveEnvironment(true)["GIT_SSH_COMMAND"];

/**
 * `env` for a sandboxed command: where `~/.ssh` is hidden, git's ssh says so when it fails. An ssh
 * command the user, an `.envrc` or the command itself chose may use other keys and is left alone.
 */
export function sandboxedEnvironment(
  env: Readonly<Record<string, string>>,
  current: SandboxMode = mode,
  on: SandboxHost = host,
  net: SandboxNetwork = network,
): Readonly<Record<string, string>> {
  const chosen = env["GIT_SSH_COMMAND"] ?? PLAIN_SSH;
  if (current === "off" || chosen !== PLAIN_SSH || env["GIT_SSH"] !== undefined) return env;
  if (unusable(on, net) !== undefined) return env;
  const ssh = join(on.home, ".ssh");
  if (!on.exists(ssh) || !concealedPaths(on).concealed.includes(on.real(ssh))) return env;
  return { ...env, GIT_SSH_COMMAND: HIDDEN_KEY_SSH, GIT_SSH_VARIANT: "ssh" };
}

export interface SandboxedCommand {
  readonly executable: string;
  readonly argv: readonly string[];
}

/**
 * The folders holding a hidden path that a command could rename: the hidden path is known by name,
 * so moving one of them would show its contents under a new one.
 */
const holders = (hidden: readonly string[], folders: readonly string[]) =>
  unique(
    hidden.flatMap((path) =>
      parentsOf(path).filter((dir) =>
        folders.some((folder) => dir === folder || below(dir, folder)),
      ),
    ),
  );

/** A mount point cannot be renamed. Parents go first: a later bind covers the mounts below it. */
const mountedPins = (pinned: readonly string[]) => pinned.toSorted((a, b) => a.length - b.length);

/** Where this user may not write, a sandboxed command cannot create the file either. */
function createUnlessReadOnly(path: string, on: SandboxHost): void {
  try {
    on.create(path);
  } catch (error) {
    if (!isPermissionError(error) && (error as NodeJS.ErrnoException).code !== "EROFS") throw error;
  }
}

/**
 * The command wrapped for the sandbox, with `root` (the workspace, or an isolated copy) as the
 * writable root. Unchanged when the mode is off; callers check `sandboxRefusal` first.
 */
export function sandboxed(
  command: SandboxedCommand & {
    readonly cwd: string;
    /** False keeps a repository outside `root` read-only, for a worktree of the person's own. */
    readonly gitWrites?: boolean;
  },
  root: string,
  current: SandboxMode = mode,
  on: SandboxHost = host,
  net: SandboxNetwork = network,
): SandboxedCommand {
  const name = toolName(on);
  const tool = current === "off" || name === undefined ? undefined : on.tool(name);
  if (current === "off") return command;
  if (tool === undefined || unusable(on, net) !== undefined) {
    const refusal = sandboxRefusal(current, on, net);
    if (refusal === undefined) return command;
    throw new SandboxRefused(refusal);
  }
  const readonly = current === "readonly";
  const access = readonly ? undefined : gitAccess(root, on);
  // The `.git` file stays protected either way: git follows it later, outside the sandbox.
  const git =
    access === undefined || command.gitWrites !== false
      ? access
      : {
          ...access,
          writable: [],
          pinned: access.pinned.filter((path) => below(path, on.real(root))),
          ensure: [],
        };
  const folders = [...new Set([...writableFolders(root, on, !readonly), ...(git?.writable ?? [])])];
  const hidden = hiddenPaths(on);
  const blockNetwork = net === "block";
  if (name === "bwrap") {
    for (const hooks of git?.ensure ?? []) if (!on.exists(hooks)) on.mkdir(hooks);
    // An empty one changes nothing for git, and only an existing path can be bound read-only.
    for (const path of git?.readOnly ?? [])
      if (basename(path) === WORKTREE_CONFIG && !on.exists(path)) createUnlessReadOnly(path, on);
  }
  const kept = concealedPaths(on);
  const sockets = serviceSockets(on, blockNetwork);
  const pinned = unique([
    ...(git?.pinned ?? []),
    ...holders([...hidden, ...kept.concealed, ...sockets], folders),
    // Seatbelt knows a socket by name too. In bubblewrap its mount already holds it in place.
    ...(name === "sandbox-exec"
      ? sockets.filter((path) => folders.some((one) => below(path, one)))
      : []),
  ]);
  const inSecret = (path: string) => kept.concealed.some((folder) => below(path, folder));
  const workspace = on.exists(root) ? on.real(root) : root;
  // A workspace (and its repository) below a hidden folder stays usable.
  const repository = git ?? (inSecret(workspace) ? gitAccess(root, on) : undefined);
  const concealment = {
    concealed: kept.concealed,
    shownWritable: unique([...folders, ...pinned]).filter(inSecret),
    shown: unique([
      ...kept.shown,
      ...(readonly ? [workspace, ...(repository?.writable ?? [])] : []),
      ...(git?.readOnly ?? []).filter((path) => on.exists(path)),
    ]).filter(inSecret),
  };
  if (name === "sandbox-exec") {
    const profile = seatbeltProfile(folders, {
      readOnly: git?.readOnly ?? [],
      pinned,
      hidden,
      sockets,
      blockNetwork,
      ...concealment,
    });
    return { executable: tool, argv: ["-p", profile, command.executable, ...command.argv] };
  }
  const prefix = bwrapArguments([...folders, ...mountedPins(pinned)], command.cwd, {
    readOnly: (git?.readOnly ?? []).filter((path) => on.exists(path)),
    hidden: unique([...hidden, ...sockets, ...deniedPrograms(on)]),
    blockNetwork,
    isFolder: on.isFolder,
    ...concealment,
  });
  return { executable: tool, argv: [...prefix, command.executable, ...command.argv] };
}

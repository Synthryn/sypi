import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { deniedFolders } from "../tools/denied-paths.ts";

/** `workspace`: commands read broadly but write only in the workspace, temp dirs and cache dirs. */
export type SandboxMode = "off" | "workspace";

export interface SandboxHost {
  readonly platform: NodeJS.Platform;
  /** The resolved path of a platform tool, or undefined when it is not installed. */
  readonly tool: (name: string) => string | undefined;
  readonly home: string;
  readonly tmp: string;
  readonly exists: (path: string) => boolean;
  readonly real: (path: string) => string;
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
};

let mode: SandboxMode = "off";
let host: SandboxHost = systemHost;

/** Installs the process-wide sandbox mode; `via` replaces the platform lookup (tests). */
export function setSandbox(next: SandboxMode, via: SandboxHost = systemHost): void {
  mode = next;
  host = via;
}

function toolName(on: SandboxHost): "sandbox-exec" | "bwrap" | undefined {
  return on.platform === "darwin" ? "sandbox-exec" : on.platform === "linux" ? "bwrap" : undefined;
}

/** Why commands cannot run while the sandbox is on; undefined when they can. */
export function sandboxRefusal(
  current: SandboxMode = mode,
  on: SandboxHost = host,
): string | undefined {
  if (current === "off") return undefined;
  const name = toolName(on);
  if (name === undefined)
    return `The command sandbox (runtime.sandbox "workspace") is not supported on ${on.platform}, so commands are refused. Set runtime.sandbox to "off" to run them unsandboxed.`;
  if (on.tool(name) === undefined)
    return `The command sandbox (runtime.sandbox "workspace") needs ${name}, which is not installed, so commands are refused. ${
      name === "bwrap"
        ? "Install bubblewrap (for example `apt install bubblewrap`)"
        : "Restore /usr/bin/sandbox-exec"
    }, or set runtime.sandbox to "off" to run them unsandboxed.`;
  return undefined;
}

/**
 * Folders a sandboxed command may write besides the workspace: temp dirs and the caches package
 * managers and compilers keep in the home folder. Only existing ones are returned.
 */
export function writableFolders(root: string, on: SandboxHost = host): string[] {
  const wanted = [
    root,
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

/** Names inside a git directory that git runs as programs (hooks, or config such as core.fsmonitor and core.pager). */
const GIT_EXEC_VECTORS = ["hooks", "config", "config.worktree"];

export interface GitAccess {
  /** The repository's git directory and common directory: git must write here (index, objects, refs). */
  readonly writable: string[];
  /** What inside them (and the `.git` file or folder itself) stays read-only because git later runs it unsandboxed. */
  readonly readOnly: string[];
}

/**
 * The git directories of the repository that holds `root` (the root itself or a parent, as for a
 * subfolder workspace or an isolated worktree), found by reading `.git` rather than running git.
 */
export function gitAccess(root: string, on: SandboxHost = host): GitAccess {
  const writable: string[] = [];
  const readOnly: string[] = [];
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
        const dirs = [gitDir];
        try {
          dirs.push(resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim()));
        } catch {
          // Not a linked worktree: the git directory is the common directory.
        }
        for (const found of dirs.filter((one) => on.exists(one)).map((one) => on.real(one))) {
          writable.push(found);
          readOnly.push(...GIT_EXEC_VECTORS.map((name) => join(found, name)));
        }
        // A linked worktree's `.git` file says where git looks: keep it from being repointed.
        if (linked) readOnly.push(on.real(dotGit));
      } catch {
        // An unreadable .git leaves git unusable rather than the sandbox weaker.
      }
      break;
    }
    if (dirname(dir) === dir) break;
  }
  return { writable: [...new Set(writable)], readOnly: [...new Set(readOnly)] };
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
  /** Paths that can be neither read nor written. */
  readonly hidden?: readonly string[];
}

const quoted = (path: string) => `"${path.replace(/[\\"]/gu, "\\$&")}"`;
const subpaths = (paths: readonly string[]) =>
  paths.map((path) => `(subpath ${quoted(path)})`).join(" ");

/**
 * The Seatbelt profile: everything allowed except writes outside `folders`. Later rules win, so
 * the read-only and hidden paths are denied after the allow. Apple events and launchd job
 * submission are denied so a command cannot ask another process to write for it.
 */
export function seatbeltProfile(
  folders: readonly string[],
  rules: Omit<SandboxRules, "folders"> = {},
): string {
  const { readOnly = [], hidden = [] } = rules;
  return [
    "(version 1)",
    "(allow default)",
    "(deny appleevent-send)",
    "(deny file-write*)",
    `(allow file-write* ${subpaths(folders)}` +
      ` (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper")` +
      ` (regex #"^/dev/fd/")` +
      ` (regex #"^/dev/ttys[0-9]+$"))`,
    ...(readOnly.length > 0 ? [`(deny file-write* ${subpaths(readOnly)})`] : []),
    ...(hidden.length > 0 ? [`(deny file-read* file-write* ${subpaths(hidden)})`] : []),
  ].join("\n");
}

/**
 * The bubblewrap arguments: the whole filesystem read-only, `folders` writable, then read-only
 * binds over `readOnly`, and a tmpfs (folder) or empty file over `hidden`. Mounts apply in order,
 * so the later ones win. Paths that do not exist cannot be bound and are left out by the caller.
 */
export function bwrapArguments(
  folders: readonly string[],
  cwd: string,
  rules: Omit<SandboxRules, "folders"> & { readonly isFolder?: (path: string) => boolean } = {},
): string[] {
  const { readOnly = [], hidden = [], isFolder = () => true } = rules;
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
      isFolder(path) ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path],
    ),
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

/**
 * The command wrapped for the sandbox, with `root` (the workspace, or an isolated copy) as the
 * writable root. Unchanged when the mode is off; callers check `sandboxRefusal` first.
 */
export function sandboxed(
  command: SandboxedCommand & { readonly cwd: string },
  root: string,
  current: SandboxMode = mode,
  on: SandboxHost = host,
): SandboxedCommand {
  const name = toolName(on);
  const tool = current === "off" || name === undefined ? undefined : on.tool(name);
  if (tool === undefined) {
    if (current === "off") return command;
    throw new Error(sandboxRefusal(current, on));
  }
  const git = gitAccess(root, on);
  const folders = [...new Set([...writableFolders(root, on), ...git.writable])];
  const hidden = hiddenPaths(on);
  const prefix =
    name === "sandbox-exec"
      ? ["-p", seatbeltProfile(folders, { readOnly: git.readOnly, hidden })]
      : bwrapArguments(folders, command.cwd, {
          readOnly: git.readOnly.filter((path) => on.exists(path)),
          hidden,
          isFolder: (path) => statSync(path).isDirectory(),
        });
  return { executable: tool, argv: [...prefix, command.executable, ...command.argv] };
}

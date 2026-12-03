import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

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
    return `The command sandbox (sandbox.mode "workspace") is not supported on ${on.platform}, so commands are refused. Set runtime.sandbox to "off" to run them unsandboxed.`;
  if (on.tool(name) === undefined)
    return `The command sandbox (sandbox.mode "workspace") needs ${name}, which is not installed, so commands are refused. ${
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

const quoted = (path: string) => `"${path.replace(/[\\"]/gu, "\\$&")}"`;

/** The Seatbelt profile: everything allowed except writes outside `folders`. */
export function seatbeltProfile(folders: readonly string[]): string {
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${folders.map((path) => `(subpath ${quoted(path)})`).join(" ")}` +
      ` (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper")` +
      ` (regex #"^/dev/fd/")` +
      ` (regex #"^/dev/ttys[0-9]+$"))`,
  ].join("\n");
}

/** The bubblewrap arguments: the whole filesystem read-only, `folders` writable. */
export function bwrapArguments(folders: readonly string[], cwd: string): string[] {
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
  const folders = writableFolders(root, on);
  const prefix =
    name === "sandbox-exec"
      ? ["-p", seatbeltProfile(folders)]
      : bwrapArguments(folders, command.cwd);
  return { executable: tool, argv: [...prefix, command.executable, ...command.argv] };
}

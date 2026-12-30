import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep, delimiter } from "node:path";
import {
  below,
  excludeFromGit,
  gitAccess,
  unique,
  WORKTREE_CONFIG,
  SandboxRefused,
  hasCode,
} from "./sandbox-git.ts";
import { deniedFolders } from "../tools/denied-paths.ts";
import { nonInteractiveEnvironment } from "./command-env.ts";
import { noForkFilter } from "./no-fork-filter.ts";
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

const isPermissionError = (error: unknown) => hasCode(error, "EACCES", "EPERM");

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

/** The `runtime.sandbox` and `runtime.sandboxNetwork` in force. */
export const sandboxSettings = () => ({ mode, network });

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

/** The platform's sandbox program, for a caller with rules of its own; throws when it cannot run. */
export function platformSandbox(
  what: string,
  net: SandboxNetwork = "block",
): { name: "sandbox-exec" | "bwrap"; tool: string } {
  const problem = unusable(host, net);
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
      ` (literal "/dev/ptmx") (regex #"^/dev/fd/"))`,
    // The person's terminals. One the command opened through /dev/ptmx carries the extension.
    '(deny file-read-data file-write* (regex #"^/dev/[pt]ty[a-zA-Z0-9]+$"))',
    '(allow file-read-data file-write* (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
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
 * The bubblewrap arguments: its own process, IPC and user namespaces and a /dev of its own; the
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
    // Run as root, a command would otherwise keep the capability to unmount what hides a folder.
    "--cap-drop",
    "ALL",
    "--unshare-pid",
    "--unshare-ipc",
    "--ro-bind",
    "/",
    "/",
    // Its own, with null, zero, full, random, urandom, tty, ptmx, pts and shm: the machine's holds the
    // person's terminals.
    "--dev",
    "/dev",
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

/** The secret folders, as the person wrote them and as paths. */
function secretFolders(on: SandboxHost): { name: string; path: string }[] {
  const ssh = join(on.home, ".ssh");
  return (secrets.hiddenFolders ?? DEFAULT_SECRET_FOLDERS)
    .map((name) => ({
      name,
      path: resolve(name === "~" || name.startsWith("~/") ? join(on.home, name.slice(2)) : name),
    }))
    .filter(({ path }) => secrets.gitOverSsh !== true || path !== ssh);
}

/** What the command sandbox keeps from a plugin it holds, for the plugin's own failure texts. */
export function sandboxNote(on: SandboxHost = host, net: SandboxNetwork = network): string {
  const folders = secretFolders(on);
  const hides = [...folders.map(({ name }) => name), "container engine sockets"].join(", ");
  const stops = [
    ...(net === "block" ? ["the network"] : []),
    on.platform === "darwin"
      ? "Apple events, opening apps and the Keychain"
      : "the desktop's own sockets",
  ].join(", ");
  const ssh = folders.some(({ path }) => path === join(on.home, ".ssh"))
    ? ", or runtime.sandboxGitOverSsh on to open ~/.ssh alone"
    : "";
  return [
    "SyPi runs this plugin in the command sandbox.",
    `To lift that, set runtime.sandbox to "off" and restart SyPi${ssh}.`,
    `Hidden: ${hides}.`,
    `Closed: ${stops}.`,
    "Writable: the workspace, temp and cache folders.",
  ].join(" ");
}

/** SyPi's home folders (the override and the default), its state folder and the secret folders. */
function concealedPaths(on: SandboxHost): { concealed: string[]; shown: string[] } {
  const override = process.env["SYPI_HOME"];
  const homes = [
    ...(override !== undefined && isAbsolute(override) ? [override] : []),
    join(on.home, ".sypi"),
  ];
  const real = (paths: string[]) =>
    unique(paths.filter((path) => on.exists(path)).map((path) => on.real(path)));
  const listed = secretFolders(on).map(({ path }) => path);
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
        "/private/tmp/.X11-unix",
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
    // An X server lets a client read the screen and type into other windows.
    "/tmp/.X11-unix",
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
  /** What the wrapped command has to be given on file descriptor 3. */
  readonly fd3?: Uint8Array;
}

/** bubblewrap's options, and the filter they read, for a process that starts no other. */
export const noForkInBwrap = () => ({ options: ["--seccomp", "3"], fd3: noForkFilter() });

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

/** Whether it was made: where this user may not write, a sandboxed command cannot create it either. */
function createUnlessReadOnly(path: string, on: SandboxHost): boolean {
  try {
    on.create(path);
    return true;
  } catch (error) {
    if (!isPermissionError(error) && (error as NodeJS.ErrnoException).code !== "EROFS") throw error;
    return false;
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
    /** The caller's own folders, usable though SyPi's home and state are hidden. */
    readonly own?: { readonly readable: readonly string[]; readonly writable: readonly string[] };
    /** No child processes. */
    readonly noFork?: boolean;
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
  const access = readonly ? undefined : gitAccess(root, on, writableFolders(root, on));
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
  const own = command.own?.writable ?? [];
  const folders = [
    ...new Set([...writableFolders(root, on, !readonly), ...(git?.writable ?? []), ...own]),
  ];
  const hidden = hiddenPaths(on);
  const blockNetwork = net === "block";
  const workspace = on.exists(root) ? on.real(root) : root;
  const kept = concealedPaths(on);
  const inSecret = (path: string) => kept.concealed.some((folder) => below(path, folder));
  // A workspace (and its repository) below a hidden folder stays usable.
  const repository = git ?? gitAccess(root, on, writableFolders(root, on));
  // Readonly keeps the temp folders writable, and the workspace or its repository may be in one.
  const protectedPaths = readonly
    ? unique([workspace, ...(repository?.writable ?? []), ...(repository?.readOnly ?? [])])
    : (git?.readOnly ?? []);
  if (name === "bwrap") {
    for (const hooks of git?.ensure ?? []) if (!on.exists(hooks)) on.mkdir(hooks);
    // An empty one changes nothing for git, and only an existing path can be bound read-only.
    for (const path of git?.readOnly ?? [])
      if (basename(path) === WORKTREE_CONFIG && !on.exists(path)) createUnlessReadOnly(path, on);
    for (const path of repository?.included ?? []) {
      // Under readonly the workspace cannot be written, so nothing needs to be there.
      if (on.exists(path) || (readonly && below(path, workspace))) continue;
      if (!on.exists(dirname(path))) on.mkdir(dirname(path));
      if (createUnlessReadOnly(path, on) && repository?.home) excludeFromGit(path, repository.home);
    }
    // A mount holds what a link leads to, not the link, which a command could then replace.
    const link = repository?.linked.find((path) => on.exists(path));
    if (link !== undefined)
      throw new SandboxRefused(
        `The command was not run: git config includes ${link}, a link the sandbox cannot protect. Name the file it points to in the include instead.`,
      );
  }
  const sockets = serviceSockets(on, blockNetwork);
  const pinned = unique([
    ...(git?.pinned ?? []),
    // Otherwise the folder could be swapped for a link and its target handed out next time.
    ...own,
    ...holders([...hidden, ...kept.concealed, ...sockets], folders),
    // Renaming a folder above a protected path would let a command write another in its place.
    ...holders(protectedPaths, folders).filter((path) => on.exists(path)),
    // Seatbelt knows a socket by name too. In bubblewrap its mount already holds it in place.
    ...(name === "sandbox-exec"
      ? sockets.filter((path) => folders.some((one) => below(path, one)))
      : []),
  ]);
  const concealment = {
    concealed: kept.concealed,
    shownWritable: unique([...folders, ...pinned]).filter(inSecret),
    shown: unique([
      ...kept.shown,
      ...(readonly ? [workspace, ...(repository?.writable ?? [])] : []),
      ...(command.own?.readable ?? []),
      ...protectedPaths.filter((path) => on.exists(path)),
    ]).filter(inSecret),
  };
  if (name === "sandbox-exec") {
    const profile = seatbeltProfile(folders, {
      readOnly: protectedPaths,
      pinned,
      hidden,
      sockets,
      blockNetwork,
      ...concealment,
    });
    const rules = command.noFork ? `${profile}\n(deny process-fork)` : profile;
    return { executable: tool, argv: ["-p", rules, command.executable, ...command.argv] };
  }
  const prefix = bwrapArguments([...folders, ...mountedPins(pinned)], command.cwd, {
    readOnly: protectedPaths.filter((path) => on.exists(path)),
    hidden: unique([...hidden, ...sockets, ...deniedPrograms(on)]),
    blockNetwork,
    isFolder: on.isFolder,
    ...concealment,
  });
  const argv = [...prefix, command.executable, ...command.argv];
  if (!command.noFork) return { executable: tool, argv };
  const { options, fd3 } = noForkInBwrap();
  return { executable: tool, argv: [...options, ...argv], fd3 };
}

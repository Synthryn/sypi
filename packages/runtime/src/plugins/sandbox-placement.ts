import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import {
  noForkInBwrap,
  platformSandbox,
  quoted,
  sandboxed,
  sandboxedEnvironment,
  sandboxNote,
  type SandboxMode,
  type SandboxNetwork,
  sandboxSettings,
} from "../commands/sandbox.ts";
import { namesOfficial, type PackageBytes } from "./catalog.ts";
import type { InstallReceiptStore } from "./install-receipts.ts";
import { type HostPlacement, processPlacement } from "./placement.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

let enabled = false;

/** Installs the process-wide choice (`plugins.sandbox`); a running plugin keeps how it started. */
export function setPluginSandbox(on: boolean): void {
  enabled = on;
}

type Installs = Pick<InstallReceiptStore, "isOfficial">;

/**
 * Whether `plugins.sandbox` confines this package: everything but the official packages, known by
 * their bytes. A manifest names its own origin, so the origin alone proves nothing.
 */
export const confinesPlugin = (bytes: PackageBytes, installs: Installs): boolean =>
  enabled && !installs.isOfficial(bytes);

/**
 * Whether a package that calls itself official is confined because nothing shows that it is: it was
 * installed before that was recorded, its files changed, or it only poses as one.
 */
export const heldAsUnconfirmed = (bytes: PackageBytes, installs: Installs): boolean =>
  namesOfficial(bytes) && confinesPlugin(bytes, installs);

type Declared = Pick<PluginManifest, "permissionMode" | "requestedCapabilities" | "machineUse">;

/**
 * What the sandbox opens to a confined package. One that declares no direct use of the machine gets
 * nothing (undefined): no network, only system files and its own package. Declarations are prose, so
 * each kind opens what that kind needs in the command sandbox: `network` or `listen` the network,
 * `programs` child processes, `workspaceWrites` the workspace. Secret folders stay hidden. A
 * capability the host performs itself opens nothing, except `command.prepare`, whose command the
 * package starts.
 */
export function declaredAccess(manifest: Declared) {
  const inherits = manifest.permissionMode === "inherit-profile";
  const prepares = manifest.requestedCapabilities.includes("command.prepare");
  const needs = (kind: keyof NonNullable<Declared["machineUse"]>) =>
    inherits || (manifest.machineUse?.[kind]?.length ?? 0) > 0;
  const declares =
    inherits || prepares || Object.values(manifest.machineUse ?? {}).some((uses) => uses?.length);
  if (!declares) return undefined;
  return {
    network: needs("network") || needs("listen"),
    programs: prepares || needs("programs"),
    workspaceWrites: prepares || needs("workspaceWrites"),
  };
}

/**
 * How the package's process has to start; undefined when nothing confines it.
 *
 * With `runtime.sandbox` on, a package that starts programs runs in the command sandbox too, so
 * what it starts is held like the `command` tool.
 */
export function pluginPlacement(
  manifest: Declared,
  identity: PackageBytes,
  workspace: string,
  installs: Installs,
): HostPlacement | undefined {
  const access = declaredAccess(manifest);
  const user = sandboxSettings();
  if (confinesPlugin(identity, installs)) {
    if (access === undefined) return sandboxPlacement;
    return commandPlacement(workspace, {
      confined: true,
      mode: user.mode === "readonly" || !access.workspaceWrites ? "readonly" : "workspace",
      network: user.network !== "block" && access.network ? "allow" : "block",
      noFork: !access.programs,
    });
  }
  // One that asks the host for `command.prepare` has each command wrapped there instead.
  const prepares = manifest.requestedCapabilities.includes("command.prepare");
  if (user.mode === "off" || prepares || access?.programs !== true) return undefined;
  return commandPlacement(workspace, { ...user, confined: false, noFork: false });
}

/** What a runtime needs to start: system files, none of them a person's own. */
const SYSTEM = {
  "sandbox-exec": [
    "/System",
    "/usr/bin",
    "/usr/lib",
    "/usr/libexec",
    "/usr/sbin",
    "/usr/share",
    "/bin",
    "/sbin",
    "/private/etc",
    "/private/var/db/dyld",
    "/private/var/db/timezone",
    // Not all of /dev: it holds the person's terminals.
    "/dev/null",
    "/dev/zero",
    "/dev/random",
    "/dev/urandom",
    "/dev/fd",
    // Not all of Homebrew: `var` and `etc` hold local databases and service settings.
    ...["/opt/homebrew", "/usr/local"].flatMap((prefix) =>
      ["Cellar", "opt", "lib", "etc/openssl@3"].map((name) => `${prefix}/${name}`),
    ),
  ],
  bwrap: ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/nix/store"],
} as const;

/** The runtime's program and its libraries, not what else a person keeps beside them. */
function runtimeFiles(executable: string): string[] {
  const prefix = dirname(dirname(executable));
  const home = realPath(homedir());
  const personal = prefix === home || dirname(prefix) === home;
  const installed = basename(dirname(executable)) === "bin" && prefix !== "/" && !personal;
  return installed ? [executable, join(prefix, "lib")] : [executable];
}

const PLUGIN_SANDBOX = "plugins.sandbox is on, but the plugin sandbox";

const HEAP_FLAG = "--max-old-space-size=256";

const runtimeArgv = (executable: string, argv: readonly string[]) => [
  ...(executable === realPath(process.execPath) ? [HEAP_FLAG] : []),
  ...argv,
];

function ownFolders(writable: readonly string[]): string[] {
  return writable
    .filter((path) => existsSync(path))
    .map((path) => {
      // Its target would become writable, and the plugin may have made the link itself.
      if (lstatSync(path).isSymbolicLink()) throw new Error(`plugin folder is a link: ${path}`);
      return realPath(path);
    });
}

interface Launch {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
}

/**
 * The launch wrapped so that the plugin has no network, reads only system files and its own
 * package, and writes only `writable`. Throws when this machine cannot do that: a plugin that
 * should be confined never starts without it.
 */
export function confined(launch: Launch, writable: readonly string[]) {
  const { name, tool } = platformSandbox(PLUGIN_SANDBOX);
  const cwd = realPath(launch.cwd);
  const executable = realPath(launch.executable);
  const own = ownFolders(writable);
  const packaged = !relative(cwd, executable).startsWith("..");
  const readable = [...SYSTEM[name], ...(packaged ? [] : runtimeFiles(executable)), cwd];
  const command = [executable, ...runtimeArgv(executable, launch.argv)];
  if (name === "sandbox-exec")
    return { executable: tool, argv: ["-p", seatbelt(readable, own), ...command] };
  const { options, fd3 } = noForkInBwrap();
  const argv = [
    ...options,
    "--unshare-all",
    // Run as root, the plugin would otherwise keep the capability to remount folders writable.
    "--cap-drop",
    "ALL",
    "--die-with-parent",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    ...readable.flatMap((path) => ["--ro-bind-try", path, path]),
    ...own.flatMap((path) => ["--bind", path, path]),
    "--chdir",
    cwd,
    "--",
    ...command,
  ];
  return { executable: tool, argv, fd3 };
}

const paths = (list: readonly string[]) =>
  list.map((path) => `(subpath ${quoted(path)})`).join(" ");

function seatbelt(readable: readonly string[], writable: readonly string[]): string {
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    // Without a fork there is no child to leave behind; worker threads still start.
    "(deny process-fork)",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    // Services such as launchd start programs outside; this one only answers who the user is.
    "(deny mach-lookup)",
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    "(deny mach-priv-task-port)",
    "(deny process-info* (target others))",
    // Another process's arguments come with its start-up environment.
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    "(deny file-read-data)",
    `(allow file-read-data (literal "/") ${paths([...readable, ...writable])})`,
    // The same files under the data volume's own name.
    '(deny file-read-data (subpath "/System/Volumes/Data"))',
    "(deny file-write*)",
    `(allow file-write* (literal "/dev/null") ${paths(writable)})`,
    // Otherwise the plugin could replace its folder with a link and be given the target next time.
    ...writable.map((path) => `(deny file-write* (literal ${quoted(path)}))`),
    // A second name inside its own folder would make a private file readable.
    `(deny file-link (require-not (require-any ${paths(writable)})))`,
  ].join("\n");
}

/** Folders the host itself hands the plugin; the plugin may write there. */
const HANDED = ["SYPI_PLUGIN_STATE_DIR", "SYPI_PLUGIN_DATA_DIR"];

/** The person chose this folder, so it may be a link of theirs. */
const themes = (path: string | undefined) =>
  path !== undefined && existsSync(path) ? [realPath(path)] : [];

const handed = (env: Readonly<Record<string, string>>) => [
  ...HANDED.flatMap((name) => env[name] ?? []),
  ...themes(env["SYPI_PLUGIN_THEMES_DIR"]),
];

/** One process per plugin, inside the operating-system sandbox. */
export const sandboxPlacement: HostPlacement = {
  start: (launch) => processPlacement.start({ ...launch, ...confined(launch, handed(launch.env)) }),
};

/** One process per plugin, inside the sandbox the `command` tool uses, with these rules. */
function commandPlacement(
  workspace: string,
  rules: { mode: SandboxMode; network: SandboxNetwork; confined: boolean; noFork: boolean },
): HostPlacement {
  return {
    start: (launch) => {
      // Asked first: the command sandbox would blame runtime.sandbox, which may well be off.
      if (rules.confined) platformSandbox(PLUGIN_SANDBOX, rules.network);
      const cwd = realPath(launch.cwd);
      const executable = realPath(launch.executable);
      const wrapped = sandboxed(
        {
          executable,
          argv: runtimeArgv(executable, launch.argv),
          cwd,
          own: {
            readable: [cwd, ...runtimeFiles(executable)],
            writable: ownFolders(handed(launch.env)),
          },
          noFork: rules.noFork,
        },
        workspace,
        rules.mode,
        undefined,
        rules.network,
      );
      const env = sandboxedEnvironment(launch.env, rules.mode, undefined, rules.network);
      // `auto` runs it without a sandbox where there is none.
      const held = !rules.confined && wrapped.executable !== executable;
      return processPlacement.start({
        ...launch,
        ...wrapped,
        env: held ? { ...env, SYPI_PLUGIN_SANDBOX_NOTE: sandboxNote() } : env,
      });
    },
  };
}

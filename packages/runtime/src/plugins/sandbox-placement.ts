import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { platformSandbox, quoted } from "../commands/sandbox.ts";
import { type HostPlacement, processPlacement } from "./placement.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

let enabled = false;

/** Installs the process-wide choice (`plugins.sandbox`); a running plugin keeps how it started. */
export function setPluginSandbox(on: boolean): void {
  enabled = on;
}

/**
 * Whether this package runs in the operating-system sandbox. One that requests a capability (or,
 * with `inherit-profile`, all of the profile's) or
 * declares direct use of the machine does not: those declarations are prose, so no rule can be
 * made from them, and the person read them before installing.
 */
export function runsSandboxed(
  manifest: Pick<PluginManifest, "permissionMode" | "requestedCapabilities" | "machineUse">,
): boolean {
  return (
    enabled &&
    manifest.permissionMode !== "inherit-profile" &&
    manifest.requestedCapabilities.length === 0 &&
    Object.values(manifest.machineUse ?? {}).every((uses) => !uses?.length)
  );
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

const HEAP_FLAG = "--max-old-space-size=256";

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
  const { name, tool } = platformSandbox("plugins.sandbox is on, but the plugin sandbox");
  const cwd = realPath(launch.cwd);
  const executable = realPath(launch.executable);
  const own = writable
    .filter((path) => existsSync(path))
    .map((path) => {
      // Its target would become writable, and the plugin may have made the link itself.
      if (lstatSync(path).isSymbolicLink()) throw new Error(`plugin folder is a link: ${path}`);
      return realPath(path);
    });
  const packaged = !relative(cwd, executable).startsWith("..");
  const readable = [...SYSTEM[name], ...(packaged ? [] : runtimeFiles(executable)), cwd];
  const command = [
    executable,
    ...(executable === realPath(process.execPath) ? [HEAP_FLAG] : []),
    ...launch.argv,
  ];
  const prefix =
    name === "sandbox-exec"
      ? ["-p", seatbelt(readable, own)]
      : [
          // The plugin is in a process namespace of its own, so all it started ends with it.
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
        ];
  return { executable: tool, argv: [...prefix, ...command] };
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

/** One process per plugin, inside the operating-system sandbox. */
export const sandboxPlacement: HostPlacement = {
  start: (launch) =>
    processPlacement.start({
      ...launch,
      ...confined(launch, [
        ...HANDED.flatMap((name) => launch.env[name] ?? []),
        ...themes(launch.env["SYPI_PLUGIN_THEMES_DIR"]),
      ]),
    }),
};

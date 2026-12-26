import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { platformSandbox, quoted } from "../commands/sandbox.ts";
import { type HostPlacement, processPlacement } from "./placement.ts";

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
    "/usr",
    "/bin",
    "/sbin",
    "/private/etc",
    "/private/var/db",
    "/dev",
    "/opt/homebrew",
  ],
  bwrap: ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/nix/store"],
} as const;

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
  const cwd = realpathSync(launch.cwd);
  const executable = realpathSync(launch.executable);
  const own = writable.filter((path) => existsSync(path)).map((path) => realpathSync(path));
  const packaged = !relative(cwd, executable).startsWith("..");
  // An installed runtime keeps its libraries beside its bin folder; a bare one is only itself.
  const runtime =
    basename(dirname(executable)) === "bin" ? dirname(dirname(executable)) : executable;
  const readable = [...SYSTEM[name], ...(packaged || runtime === "/" ? [] : [runtime]), cwd];
  const command = [
    executable,
    ...(executable === realpathSync(process.execPath) ? [HEAP_FLAG] : []),
    ...launch.argv,
  ];
  const prefix =
    name === "sandbox-exec"
      ? ["-p", seatbelt(readable, own)]
      : [
          // The plugin is in a process namespace of its own, so all it started ends with it.
          "--unshare-all",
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
    "(deny file-write*)",
    `(allow file-write* (literal "/dev/null") ${paths(writable)})`,
  ].join("\n");
}

/** Folders the host itself hands the plugin; the plugin may write there. */
const HANDED = ["SYPI_PLUGIN_STATE_DIR", "SYPI_PLUGIN_DATA_DIR", "SYPI_PLUGIN_THEMES_DIR"];

/** One process per plugin, inside the operating-system sandbox. */
export const sandboxPlacement: HostPlacement = {
  start: (launch) =>
    processPlacement.start({
      ...launch,
      ...confined(
        launch,
        HANDED.flatMap((name) => launch.env[name] ?? []),
      ),
    }),
};

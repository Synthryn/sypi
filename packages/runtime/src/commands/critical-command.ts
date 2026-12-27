import { homedir } from "node:os";
import { posix } from "node:path";
import { runsWindows } from "./command-platform.ts";
import { commandName, UNRECOGNISED_WRAPPER, withoutGitGlobals } from "./compound-command.ts";

const SYSTEM_DIRECTORIES = new Set([
  "/",
  "/Applications",
  "/Library",
  "/System",
  "/Users",
  "/Volumes",
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/home",
  "/lib",
  "/lib64",
  "/opt",
  "/private",
  "/proc",
  "/root",
  "/sbin",
  "/sys",
  "/usr",
  "/var",
]);
const HOME_WORD = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u;
const POWER = new Set(["shutdown", "reboot", "halt", "poweroff"]);

/** One spelling per Windows folder: `C:\\a\\.\\b\\*`, `/cygdrive/c/a/b` and `/c//a/b.` are all `/c/a/b`. */
const bashPath = (path: string): string =>
  posix
    .normalize(
      path
        .replaceAll("\\", "/")
        .replace(/^\/\/[?.]\//u, "")
        .replace(/^([a-z]):/iu, "/$1"),
    )
    .toLowerCase()
    .replace(/^(?:\/proc)?\/cygdrive(?=\/)/u, "")
    .replace(/(?<=[^/])[. ]+(?=\/|$)/gu, "")
    .replace(/\/\*?$/u, "");

/** A drive, a system folder, a home folder or a profile folder, written for bash (`/c/..`) or Windows (`C:\..`). */
function windowsRootish(target: string): boolean {
  const path = bashPath(target);
  // A short (8.3) name directly on a drive hides which folder it is.
  return (
    path === bashPath(homedir()) ||
    /^\/[a-z](?:\/(?:windows|program files(?: \(x86\))?|programdata|users(?:\/[^/]+)?|[^/]*~\d+[^/]*))?$/u.test(
      path,
    )
  );
}

/** Whether `target` is a system directory, the home directory, or everything directly inside one. */
function rootish(target: string): boolean {
  let path = target;
  const home = HOME_WORD.exec(path);
  if (home) path = homedir() + path.slice(home[0].length);
  if (runsWindows() && windowsRootish(path)) return true;
  if (!path.startsWith("/")) return false;
  path = posix.normalize(path).replace(/\/\*$/u, "") || "/";
  if (path.length > 1) path = path.replace(/\/+$/u, "");
  return SYSTEM_DIRECTORIES.has(path) || path === homedir();
}

/** Whether `args` ask for recursion and name the flags apart from the targets. */
function recursiveTargets(args: readonly string[]): { recursive: boolean; targets: string[] } {
  let recursive = false;
  const targets: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === "--") options = false;
    else if (options && arg.startsWith("--")) recursive ||= arg === "--recursive";
    else if (options && arg.startsWith("-") && arg.length > 1) recursive ||= /[rR]/u.test(arg);
    else targets.push(arg);
  }
  return { recursive, targets };
}

function forcePush(args: readonly string[]): boolean {
  let options = true;
  return args.slice(1).some((arg) => {
    if (arg === "--") options = false;
    if (options && arg.startsWith("--")) return arg.startsWith("--forc");
    if (options && arg.startsWith("-")) return arg.includes("f");
    return arg.startsWith("+");
  });
}

/**
 * Why one normalized command (program first, wrappers and git globals removed) can do damage that
 * is hard to undo, judged by the shape of its argv alone; undefined for an ordinary command.
 */
function criticalPiece(piece: readonly string[]): string | undefined {
  const [head, ...args] = withoutGitGlobals(piece);
  if (head === undefined) return undefined;
  if (head === UNRECOGNISED_WRAPPER) return "runs something the safety checks cannot follow";
  const name = commandName(head);
  if (name === "rm") {
    const { recursive, targets } = recursiveTargets(args);
    if (args.includes("--no-preserve-root"))
      return "removes files without protecting the root directory";
    if (recursive && targets.some(rootish)) return "recursively deletes a system or home directory";
  }
  if (name === "chmod" || name === "chown" || name === "chgrp") {
    const { recursive, targets } = recursiveTargets(args);
    if (recursive && targets.some(rootish))
      return `recursively changes ${name === "chmod" ? "permissions" : "ownership"} of a system or home directory`;
  }
  if (name === "git" && args[0] === "push" && forcePush(args)) return "force-pushes git history";
  if (name === "dd" && args.some((arg) => arg.startsWith("of=/dev/")))
    return "writes directly to a device";
  if (name.startsWith("mkfs") || name.startsWith("newfs") || name === "wipefs")
    return "formats or wipes a disk";
  if (
    name === "diskutil" &&
    /^(?:erase|zero|secureErase|partitionDisk|reformat)/iu.test(args[0] ?? "")
  )
    return "erases or repartitions a disk";
  if (runsWindows() && (name === "format" || name === "diskpart"))
    return "erases or repartitions a disk";
  if (POWER.has(name)) return "stops or restarts the machine";
  return undefined;
}

/**
 * Why a command, or any command a shell script inside it starts, is critical: such a command is
 * always put to a human, whatever the approval mode or a remembered grant says. `pieces` come from
 * `commandPieces`.
 */
export function criticalCommandReason(pieces: readonly (readonly string[])[]): string | undefined {
  for (const piece of pieces) {
    const reason = criticalPiece(piece);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

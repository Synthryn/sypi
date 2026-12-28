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
/** A path to a whole disk, partition or memory device, also written as a glob. */
export const DISK_DEVICE =
  /^\/dev\/(?:r?disk[\d*?[]|(?:sd|hd|vd|xvd)[a-z*?[]|nvme[\d*?[]|mmcblk[\d*?[]|md[\d*?[]|dm-|mapper\/|disk\/|loop\d|k?mem$)/u;
/** The words a shell replaces with its working folder. */
const HERE_WORD = /^(?:\$PWD|\$\{PWD\}|\$\(pwd\)|`pwd`)(?=\/|$)/u;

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
  path = posix.normalize(path).replace(/(?:\/\.?\*+)+\/*$/u, "") || "/";
  if (path.length > 1) path = path.replace(/\/+$/u, "");
  return SYSTEM_DIRECTORIES.has(path) || path === homedir();
}

/** `target` as the shell would open it from `folder`; a word it builds at run time stays as written. */
function from(folder: string, target: string): string {
  const word = target.replace(HERE_WORD, ".");
  const home = HOME_WORD.exec(word);
  const path = home ? homedir() + word.slice(home[0].length) : word;
  if (/^(?:[$`~\\]|[a-z]:)/iu.test(path) || path.startsWith("/")) return path;
  return folder.startsWith("/") ? posix.join(folder, path) : path;
}

/** Whether `arg` is the long option `name` or an abbreviation of it, which GNU programs accept. */
const abbreviates = (arg: string, name: string): boolean =>
  arg.length > 2 && arg.startsWith("--") && name.startsWith(arg);

/** Whether `args` ask for recursion and name the flags apart from the targets. */
function recursiveTargets(args: readonly string[]): { recursive: boolean; targets: string[] } {
  let recursive = false;
  const targets: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === "--") options = false;
    else if (options && arg.startsWith("--")) recursive ||= abbreviates(arg, "--recursive");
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

/** The folders `find` searches, when it deletes what it finds. */
function findDeletes(args: readonly string[]): readonly string[] {
  const removes = args.some(
    (arg, i) =>
      arg === "-delete" ||
      (/^-(?:exec|execdir|ok|okdir)$/u.test(arg) &&
        /(?:^|\/)(?:rm|shred)$/u.test(args[i + 1] ?? "")),
  );
  if (!removes) return [];
  let start = 0;
  while (/^-(?:[HLP]|O\d*|D)$/u.test(args[start] ?? "")) start += args[start] === "-D" ? 2 : 1;
  const end = args.findIndex((arg, i) => i >= start && /^[-(!]/u.test(arg));
  const roots = args.slice(start, end < 0 ? args.length : end);
  return roots.length > 0 ? roots : ["."];
}

/** Whether `name` writes to one of the paths in `args`, as these programs do to their operands. */
function writtenPaths(name: string, args: readonly string[]): readonly string[] {
  if (name === "dd")
    return args.flatMap((arg) => (arg.startsWith("of=") ? [arg.slice("of=".length)] : []));
  if (name === ">" || name === "tee" || name === "shred" || name === "truncate") return args;
  return name === "cp" ? args.slice(-1) : [];
}

/**
 * Why one normalized command (program first, wrappers and git globals removed) can do damage that
 * is hard to undo, judged by the shape of its argv alone; undefined for an ordinary command.
 */
function criticalPiece(piece: readonly string[], folders: readonly string[]): string | undefined {
  const [head, ...args] = withoutGitGlobals(piece);
  if (head === undefined) return undefined;
  if (head === UNRECOGNISED_WRAPPER) return "runs something the safety checks cannot follow";
  const name = commandName(head);
  const anywhere = (target: string, test: (path: string) => boolean) =>
    folders.some((folder) => test(from(folder, target)));
  const dangerous = (targets: readonly string[]) =>
    targets.some((target) => anywhere(target, rootish));
  if (name === "rm") {
    const { recursive, targets } = recursiveTargets(args);
    if (args.some((arg) => arg.length > 6 && abbreviates(arg, "--no-preserve-root")))
      return "removes files without protecting the root directory";
    if (recursive && dangerous(targets)) return "recursively deletes a system or home directory";
  }
  if (name === "chmod" || name === "chown" || name === "chgrp") {
    const { recursive, targets } = recursiveTargets(args);
    if (recursive && dangerous(targets))
      return `recursively changes ${name === "chmod" ? "permissions" : "ownership"} of a system or home directory`;
  }
  if (name === "git" && args[0] === "push" && forcePush(args)) return "force-pushes git history";
  if ((name === "find" || name === "gfind") && dangerous(findDeletes(args)))
    return "deletes files across a system or home directory";
  const written = writtenPaths(name, args);
  if (
    (name === "dd" && written.some((path) => path.startsWith("/dev/"))) ||
    written.some((path) => anywhere(path, (full) => DISK_DEVICE.test(full)))
  )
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
 * `commandPieces`. Relative targets are resolved against `cwd` and every folder an earlier `cd`
 * names: a `cd` in a subshell or a failed one leaves the shell behind, so each stays possible.
 */
export function criticalCommandReason(
  pieces: readonly (readonly string[])[],
  cwd: string,
): string | undefined {
  const folders = new Set([runsWindows() ? bashPath(cwd) : cwd]);
  for (const piece of pieces) {
    const reason = criticalPiece(piece, Array.from(folders));
    if (reason !== undefined) return reason;
    const [head, ...args] = piece;
    if (head !== "cd" && head !== "pushd" && head !== "chdir") continue;
    const target = args.find((arg) => arg === "-" || !arg.startsWith("-")) ?? "~";
    // shortcut: 32 candidate folders, far above what a written script changes into.
    if (target === "-") continue;
    for (const next of Array.from(folders, (folder) => from(folder, target)))
      if (folders.size < 32) folders.add(next);
  }
  return undefined;
}

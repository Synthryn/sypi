/**
 * How one file is told apart from its other spellings, and which Windows forms are refused outright.
 * The platform and the file system are a `PathHost`, so the Windows rules run in tests anywhere.
 */
import { constants, lstatSync, realpathSync } from "node:fs";
import nodePath from "node:path";

export interface PathHost {
  readonly windows: boolean;
  readonly path: typeof nodePath;
  /** The physical path of an existing file, in the disk's own spelling (`realpathSync.native`). */
  readonly realpath: (path: string) => string;
  /** Whether `path` itself is a link (a junction is one); throws as `lstat` does. */
  readonly isLink: (path: string) => boolean;
}

export const NATIVE_HOST: PathHost = {
  windows: process.platform === "win32",
  path: nodePath,
  // POSIX keeps the call it has always used.
  realpath: (path) =>
    process.platform === "win32" ? realpathSync.native(path) : realpathSync(path),
  isLink: (path) => lstatSync(path).isSymbolicLink(),
};

const DEVICE_NAME = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/iu;
const SHORT_NAME = /^[^.]{0,6}~\d+(?:\.[^.]{0,3})?$/u;

/** Why Windows may read `path` as something other than it says; undefined for an ordinary path. */
export function windowsPathRefusal(path: string): string | undefined {
  const text = path.replaceAll("/", "\\");
  if (/^(?:\\\\[.?]|\\\?\?)(?:\\|$)/u.test(text))
    return "Windows device and \\\\?\\ paths are refused; name the file by its ordinary path";
  if (text.startsWith("\\\\")) return "network (UNC) paths are not supported on Windows";
  const drive = /^[a-z]:/iu.test(text);
  const rest = drive ? text.slice(2) : text;
  if (drive && !rest.startsWith("\\"))
    return "drive-relative paths such as C:file are refused; give the whole path";
  if (!drive && rest.startsWith("\\")) return "a rooted path needs its drive letter on Windows";
  if (rest.includes(":")) return "alternate data streams (a `:` in a file name) are refused";
  for (const part of rest.split("\\")) {
    if (part === "" || part === "." || part === "..") continue;
    if (/[. ]$/u.test(part)) return "a name ending in a dot or a space is refused on Windows";
    if (DEVICE_NAME.test((part.split(".")[0] as string).trimEnd()))
      return `${part} is a Windows device name, not a file`;
    if (/[<>"|?*]/u.test(part)) return `${part} holds a character Windows does not allow`;
  }
  return undefined;
}

const missing = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

/** A name that does not exist yet may not look like an 8.3 alias: what it would open cannot be told. */
function newName(host: PathHost, name: string): string {
  if (host.windows && SHORT_NAME.test(name))
    throw new TypeError(`${name} looks like a Windows short name; use the full name`);
  return name;
}

/**
 * The path with every link resolved; a part that does not exist yet keeps its name below the deepest
 * one that does. Windows throws when the real path cannot be established.
 */
export function physicalPath(host: PathHost, path: string): string {
  try {
    return host.realpath(path);
  } catch (error) {
    if (host.windows && !missing(error)) throw error;
    const parent = host.path.dirname(path);
    if (parent === path) return path;
    const name = newName(host, host.path.basename(path));
    return host.path.join(physicalPath(host, parent), name);
  }
}

/**
 * Windows: `parts` below `base` under the names the disk has (letter case, 8.3 names), so every
 * later check sees one spelling. Nothing past a link is renamed: the tools refuse links themselves.
 */
export function trueNames(host: PathHost, base: string, parts: readonly string[]): string[] {
  const names = [...parts];
  let current = base;
  let exists = true;
  for (const [index, part] of parts.entries()) {
    const next = host.path.join(current, part);
    if (exists) {
      try {
        if (host.isLink(next)) break;
        names[index] = host.path.basename(host.realpath(next));
      } catch (error) {
        if (!missing(error)) throw error;
        exists = false;
      }
    }
    if (!exists) newName(host, part);
    current = host.path.join(current, names[index] as string);
  }
  return names;
}

/** `realpathSync`, except on Windows where only the native call resolves 8.3 names and letter case. */
export const realDirectory = (path: string): string =>
  (process.platform === "win32" ? realpathSync.native : realpathSync)(path);

/** Whether this machine refuses `path` for its form alone, before anything asks the disk about it. */
export function refusedSpelling(path: string, host: PathHost = NATIVE_HOST): boolean {
  return host.windows && windowsPathRefusal(path) !== undefined;
}

/**
 * The flags a managed read opens with. Windows has neither flag (nor FIFOs in folders): there a
 * swapped-in link is caught by the identity each reader takes from `lstat` and compares on the handle.
 */
export function safeReadFlags(): number {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
  if (process.platform === "win32") return O_RDONLY;
  if (!O_NOFOLLOW || !O_NONBLOCK) throw new Error("safe managed file open is unavailable");
  return O_RDONLY | O_NOFOLLOW | O_NONBLOCK;
}

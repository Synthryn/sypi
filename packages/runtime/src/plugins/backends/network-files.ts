import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  openSync,
  lstatSync,
  unlinkSync,
  write,
  type ReadStream,
} from "node:fs";
import type { IncomingMessage } from "node:http";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { isUnrefusedLink } from "../../../../protocol/src/private-access.ts";
import { isDeniedPath } from "../../tools/denied-paths.ts";
import { refusedSpelling } from "../../tools/windows-paths.ts";
import { realPath } from "../../../../protocol/src/real-path.ts";

/** `path` with its directory resolved, when it names a file inside an existing directory of `root`. */
export function workspaceFile(root: string | undefined, path: string): string | undefined {
  const name = basename(path);
  if (
    root === undefined ||
    !isAbsolute(path) ||
    refusedSpelling(path) ||
    name === "" ||
    name === "." ||
    name === ".."
  )
    return undefined;
  try {
    const parent = realPath(dirname(path));
    const inside = relative(realPath(root), parent);
    return inside === ".." ||
      inside.startsWith(`..${sep}`) ||
      isAbsolute(inside) ||
      isDeniedPath(join(parent, name))
      ? undefined
      : join(parent, name);
  } catch {
    return undefined;
  }
}

/** A regular workspace file opened for sending; symlinks are refused and the size is fixed here. */
export function openUpload(
  path: string,
  limit: number,
): { readonly stream: ReadStream; readonly size: number } | undefined {
  let fd: number | undefined;
  try {
    // Windows has no O_NOFOLLOW: the file opened must be the one `lstat` saw, and that not a link.
    const seen = process.platform === "win32" ? lstatSync(path, { bigint: true }) : undefined;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (
      stat.isFile() &&
      stat.size > 0 &&
      stat.size <= limit &&
      (!seen || (!seen.isSymbolicLink() && seen.ino === fstatSync(fd, { bigint: true }).ino))
    )
      return {
        stream: createReadStream(path, { fd, start: 0, end: stat.size - 1 }),
        size: stat.size,
      };
  } catch {
    // Falls through to the cleanup below.
  }
  if (fd !== undefined) closeSync(fd);
  return undefined;
}

/** A new file for a response body; an existing path (or symlink) is never opened. */
export function createDownload(path: string): number | undefined {
  try {
    if (isUnrefusedLink(path)) return undefined;
    return openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch {
    return undefined;
  }
}

export function releaseDownload(fd: number, path: string, keep: boolean): void {
  try {
    closeSync(fd);
    if (!keep) unlinkSync(path);
  } catch {
    // A file that cannot be closed or removed is already gone from the caller's point of view.
  }
}

function writeAll(fd: number, chunk: Buffer, done: (error: Error | null) => void, from = 0): void {
  write(fd, chunk, from, chunk.length - from, null, (error, written) => {
    if (error) done(error);
    else if (from + written < chunk.length) writeAll(fd, chunk, done, from + written);
    else done(null);
  });
}

export type Saved = { readonly bytes: number } | { readonly withheld: string };

/**
 * Streams a response body into `fd`, stopping past `limit` bytes or when a credential value (given
 * as the byte forms to look for) appears anywhere in it, so the plugin never receives either.
 * `undefined` means the transfer broke off.
 */
export function saveResponse(
  response: IncomingMessage,
  fd: number,
  limit: number,
  secrets: readonly Buffer[],
): Promise<Saved | undefined> {
  const keep = Math.max(0, ...secrets.map((secret) => secret.length - 1));
  return new Promise((resolve) => {
    let bytes = 0;
    let tail = Buffer.alloc(0);
    let writing = false;
    let failed = false;
    let done = false;
    let outcome: Saved | undefined;
    // The file is only handed back once no write is still in flight.
    const settle = () => {
      if (done || writing || (outcome === undefined && !failed)) return;
      done = true;
      resolve(failed ? undefined : outcome);
    };
    const end = (value: Saved | undefined) => {
      if (outcome !== undefined || failed) return;
      if (value === undefined) failed = true;
      else outcome = value;
      if (value === undefined || "withheld" in value) response.destroy();
      settle();
    };
    if (Number(response.headers["content-length"]) > limit) {
      end({ withheld: "response-body-limit" });
      return;
    }
    response.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > limit) return end({ withheld: "response-body-limit" });
      const window = Buffer.concat([tail, chunk]);
      if (secrets.some((secret) => window.includes(secret)))
        return end({ withheld: "credential-bearing response withheld" });
      tail = window.subarray(Math.max(0, window.length - keep));
      response.pause();
      writing = true;
      writeAll(fd, chunk, (error) => {
        writing = false;
        if (error) failed = true;
        if (outcome !== undefined || failed) settle();
        else response.resume();
      });
    });
    response.on("end", () => end({ bytes }));
    response.on("error", () => end(undefined));
    response.on("aborted", () => end(undefined));
  });
}

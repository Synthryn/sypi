import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/** What a path holds right now: nothing, a regular file (hash, size, bytes when small enough), or something else. */
export type Snapshot =
  | { readonly kind: "absent" }
  | {
      readonly kind: "file";
      readonly hash: string;
      readonly size: number;
      readonly mode: number;
      readonly bytes: Buffer | undefined;
    }
  | { readonly kind: "other" };

/** Reads a file once: its bytes when they fit `maxBytes`, otherwise only its hash (streamed). */
export function snapshot(absolute: string, maxBytes: number): Snapshot {
  let stat;
  try {
    stat = lstatSync(absolute);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ||
      (error as NodeJS.ErrnoException).code === "ENOTDIR"
      ? { kind: "absent" }
      : { kind: "other" };
  }
  if (!stat.isFile()) return { kind: "other" };
  try {
    if (stat.size <= maxBytes) {
      const bytes = readFileSync(absolute);
      return {
        kind: "file",
        hash: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.length,
        mode: stat.mode & 0o7777,
        bytes,
      };
    }
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(1 << 20);
    const fd = openSync(absolute, "r");
    try {
      let n: number;
      while ((n = readSync(fd, chunk, 0, chunk.length, null)) > 0)
        hash.update(chunk.subarray(0, n));
    } finally {
      closeSync(fd);
    }
    return {
      kind: "file",
      hash: hash.digest("hex"),
      size: stat.size,
      mode: stat.mode & 0o7777,
      bytes: undefined,
    };
  } catch {
    return { kind: "other" };
  }
}

/** The path inside `workspace` a workspace-relative path names, or undefined when it would leave it. */
export function inside(workspace: string, path: string): string | undefined {
  if (path === "" || path.includes("\0") || isAbsolute(path)) return undefined;
  const absolute = join(workspace, path);
  const rel = relative(workspace, absolute);
  return rel === "" || rel.startsWith(`..${sep}`) || rel === ".." ? undefined : absolute;
}

/** Whether writing `absolute` stays in the workspace once the folders it passes through are resolved (no symlink out). */
export function contained(workspace: string, absolute: string): boolean {
  let folder = dirname(absolute);
  for (;;) {
    try {
      const real = realpathSync(folder);
      return real === workspace || real.startsWith(workspace + sep);
    } catch {
      const parent = dirname(folder);
      if (parent === folder) return false;
      folder = parent;
    }
  }
}

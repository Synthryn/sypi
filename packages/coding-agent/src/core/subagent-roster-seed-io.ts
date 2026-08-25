/**
 * Link-safe filesystem primitives behind roster seeding.
 *
 * Every read and write here binds an inode first and re-checks it after the
 * open, so a symlink or a swapped file placed between the two cannot redirect
 * a seed write outside the roster directory. The seeding policy itself lives
 * in `subagent-roster-seed.ts`; this module only owns the mechanics.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  type Stats,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { LOCK_WAIT_MS, type StampedLockResult, withStampedLock } from "./stamped-lock.ts";

const platformNoFollow = (constants as Partial<Record<"O_NOFOLLOW", number>>).O_NOFOLLOW;
export const PLATFORM_NOFOLLOW =
  platformNoFollow === undefined || platformNoFollow === 0 ? undefined : platformNoFollow;

export interface FilePolicy {
  readonly noFollow: number | undefined;
}

export interface BoundFile {
  readonly stat: Stats;
  readonly text: string;
}

export interface BoundDirectory {
  readonly path: string;
  readonly stat: Stats;
}

export type BoundRead =
  | { readonly kind: "missing" }
  | { readonly kind: "unsafe" }
  | ({ readonly kind: "file" } & BoundFile);

export type BoundWrite = "written" | "changed" | "unwritable";
export type BoundRemove = "removed" | "changed" | "unwritable";

export function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export function sameFile(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function ensureDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) return false;
  }
  try {
    mkdirSync(path, { mode: 0o700 });
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export function bindDirectory(path: string): BoundDirectory | undefined {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink() ? { path, stat } : undefined;
  } catch {
    return undefined;
  }
}

export function sameDirectory(directory: BoundDirectory): boolean {
  const current = bindDirectory(directory.path);
  return current !== undefined && sameFile(directory.stat, current.stat);
}

/**
 * Seed under the shared stamped `mkdir` lock. Losing it is not fatal here —
 * another process is already seeding — so the helper's `{ held: false }` is
 * returned to the caller as-is rather than escalated.
 */
export function withRosterLock<T>(
  parent: BoundDirectory,
  body: () => T,
  waitMs = LOCK_WAIT_MS,
): StampedLockResult<T> {
  return withStampedLock(join(parent.path, ".roster-seed.lock"), body, {
    waitMs,
    // The parent may be swapped out from under a wait; re-bind before each try.
    guard: () => sameDirectory(parent),
  });
}

export function readBoundFile(path: string, policy: FilePolicy): BoundRead {
  let checked: Stats;
  try {
    checked = lstatSync(path);
  } catch (error) {
    return isErrorCode(error, "ENOENT") ? { kind: "missing" } : { kind: "unsafe" };
  }
  if (
    policy.noFollow === undefined ||
    !checked.isFile() ||
    checked.isSymbolicLink() ||
    checked.nlink !== 1
  ) {
    return { kind: "unsafe" };
  }
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | policy.noFollow);
    const opened = fstatSync(fd);
    if (!sameFile(checked, opened) || !opened.isFile() || opened.nlink !== 1) {
      return { kind: "unsafe" };
    }
    return { kind: "file", stat: opened, text: readFileSync(fd, "utf8") };
  } catch {
    return { kind: "unsafe" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function writeOpenFile(fd: number, text: string): void {
  ftruncateSync(fd, 0);
  const bytes = Buffer.from(text);
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (written === 0) throw new Error("roster file write made no progress");
    offset += written;
  }
}

export function createBoundFile(path: string, text: string, policy: FilePolicy): boolean {
  let fd: number | undefined;
  try {
    const noFollow = policy.noFollow ?? 0;
    fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
      0o600,
    );
    writeOpenFile(fd, text);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function updateBoundFile(
  path: string,
  bound: BoundFile,
  expectedHash: string,
  text: string,
  policy: FilePolicy,
  beforeUpdate?: (path: string) => void,
): BoundWrite {
  if (policy.noFollow === undefined) return "unwritable";
  beforeUpdate?.(path);
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDWR | policy.noFollow);
    const opened = fstatSync(fd);
    if (!sameFile(bound.stat, opened) || !opened.isFile() || opened.nlink !== 1) return "changed";
    if (sha256(readFileSync(fd, "utf8")) !== expectedHash) return "changed";
    writeOpenFile(fd, text);
    return "written";
  } catch (error) {
    if (
      isErrorCode(error, "EACCES") ||
      isErrorCode(error, "EPERM") ||
      isErrorCode(error, "EROFS")
    ) {
      return "unwritable";
    }
    return "changed";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Remove a file only while its bound inode and private-file shape still hold. */
export function removeBoundFile(path: string, bound: BoundFile, policy: FilePolicy): BoundRemove {
  if (policy.noFollow === undefined) return "unwritable";
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | policy.noFollow);
    const opened = fstatSync(fd);
    if (!sameFile(bound.stat, opened) || !opened.isFile() || opened.nlink !== 1) return "changed";
  } catch (error) {
    return isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM") ? "unwritable" : "changed";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }

  try {
    const current = lstatSync(path);
    if (!sameFile(bound.stat, current) || !current.isFile() || current.nlink !== 1)
      return "changed";
    unlinkSync(path);
    return "removed";
  } catch (error) {
    return isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM") ? "unwritable" : "changed";
  }
}

export function rewriteBoundFile(
  path: string,
  policy: FilePolicy,
  rewrite: (current: string) => string | undefined,
): boolean {
  if (policy.noFollow === undefined) return false;
  let checked: Stats;
  try {
    checked = lstatSync(path);
  } catch {
    return false;
  }
  if (!checked.isFile() || checked.isSymbolicLink() || checked.nlink !== 1) return false;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDWR | policy.noFollow);
    const opened = fstatSync(fd);
    if (!sameFile(checked, opened) || !opened.isFile() || opened.nlink !== 1) return false;
    const next = rewrite(readFileSync(fd, "utf8"));
    if (next === undefined) return false;
    writeOpenFile(fd, next);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

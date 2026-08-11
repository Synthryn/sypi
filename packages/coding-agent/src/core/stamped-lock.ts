/**
 * SyPi stamped lock. Implements the `mkdir`-based cross-process lock behind roster
 * seeding.
 *
 * `mkdir` is the atomic create-or-fail primitive available everywhere without a
 * dependency, and the holder's identity is written INSIDE the directory: a stat
 * of the lock cannot tell ours from a replacement made after external recovery
 * removed it, because a filesystem that recycles inode numbers (ext4) hands the
 * replacement the same dev/ino and both operations can land in one timestamp
 * granule. Release therefore removes only a lock still carrying our stamp.
 *
 * Contention fails closed: age cannot distinguish a crashed process from a
 * paused live holder, so a lock is waited for and never stolen.
 *
 * Failure semantics use one shape, and the caller decides what it means.
 * Acquisition failure is a returned `{ held: false, reason }`, never a throw,
 * because whether losing the lock is fatal is the caller's policy and not the
 * lock's: roster seeding, currently the only caller, reads it as "another
 * process is seeding" and skips, while a caller for whom a dropped write must
 * not look like a completed one would escalate the same result to a throw.
 * Only a throw from `body` itself propagates.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

/** Default ceiling on waiting for a lock held by someone else. */
export const LOCK_WAIT_MS = 2_000;
const LOCK_RETRY_MS = 15;
/** Name of the identity stamp written inside a held lock directory. */
const LOCK_STAMP_FILE = "owner";
/** Owner-only, explicitly: a lock guards single-user state and umask must not
 *  get a say in who may drop a stamp into it. */
const LOCK_MODE = 0o700;
const STAMP_MODE = 0o600;

// A shared buffer backs a synchronous, dependency-free sleep between tries.
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export type StampedLockFailure =
  /** Held by another holder for the whole wait, or `guard` refused. */
  | "contended"
  /** The lock path is not a directory we may trust, or the filesystem refused. */
  | "unsafe"
  /** The lock was created but its identity stamp could not be written. */
  | "unstamped";

export type StampedLockResult<T> =
  | { readonly held: true; readonly value: T }
  | { readonly held: false; readonly reason: StampedLockFailure; readonly cause?: unknown };

export interface StampedLockOptions {
  /** Milliseconds to keep retrying a lock held by someone else. */
  readonly waitMs?: number;
  /**
   * Checked before every acquisition attempt; false abandons the attempt with
   * `"contended"`. Lets a caller re-verify what the lock protects (a swapped
   * parent directory, say) without the lock knowing what that is.
   */
  readonly guard?: () => boolean;
}

function stampLock(stamp: string, token: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(stamp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, STAMP_MODE);
    const bytes = Buffer.from(token);
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset, offset);
      if (written === 0) return false;
      offset += written;
    }
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function stampedBy(stamp: string, token: string): boolean {
  try {
    const stat = lstatSync(stamp);
    // A replacement is free to put anything at this name; only read a plain file.
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return false;
    return readFileSync(stamp, "utf8") === token;
  } catch {
    return false;
  }
}

/**
 * Run `body` while holding the lock directory at `lock`. See the module note
 * for why failure is returned rather than thrown.
 */
export function withStampedLock<T>(
  lock: string,
  body: () => T,
  options?: StampedLockOptions,
): StampedLockResult<T> {
  const stamp = join(lock, LOCK_STAMP_FILE);
  const token = `${process.pid}.${randomUUID()}`;
  const deadline = Date.now() + (options?.waitMs ?? LOCK_WAIT_MS);
  for (;;) {
    if (options?.guard !== undefined && !options.guard()) {
      return { held: false, reason: "contended" };
    }
    try {
      mkdirSync(lock, { mode: LOCK_MODE });
      break;
    } catch (error) {
      if (!isErrorCode(error, "EEXIST")) return { held: false, reason: "unsafe", cause: error };
      // Never wait on — nor later stamp through — something that only looks
      // like a lock: a symlink here would redirect the stamp write outside.
      try {
        const stat = lstatSync(lock);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          return { held: false, reason: "unsafe" };
        }
      } catch (statError) {
        if (isErrorCode(statError, "ENOENT")) continue; // released between the two calls
        return { held: false, reason: "unsafe", cause: statError };
      }
      if (Date.now() >= deadline) return { held: false, reason: "contended", cause: error };
      sleepSync(LOCK_RETRY_MS);
    }
  }

  const stamped = stampLock(stamp, token);
  try {
    return stamped ? { held: true, value: body() } : { held: false, reason: "unstamped" };
  } finally {
    try {
      // Remove only a lock still carrying this holder's stamp, so a replacement
      // left by external recovery survives. An unstamped lock is the one just
      // created here, whose stamp write failed, so nothing else can own it.
      if (!stamped) rmdirSync(lock);
      else if (stampedBy(stamp, token)) {
        rmSync(stamp, { force: true });
        rmdirSync(lock);
      }
    } catch {
      // External cleanup may have removed a crashed process's lock.
    }
  }
}

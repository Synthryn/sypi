import { isRecord } from "../../../protocol/src/value-guards.ts";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

export class PrivateTextError extends TypeError {}

export class PrivateFileBusyError extends Error {
  /** Set when the lock is held by a process that is still alive. */
  readonly ownerPid: number | undefined;
  constructor(ownerPid?: number) {
    super("private state file is being updated");
    this.name = "PrivateFileBusyError";
    this.ownerPid = ownerPid;
  }
}

function errno(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

function absolute(value: string, name: string): string {
  if (!isAbsolute(value) || value.includes("\0"))
    throw new TypeError(`${name} must be an absolute path`);
  return resolve(value);
}

function inside(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return (
    pathFromRoot === "" ||
    (!isAbsolute(pathFromRoot) && pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`))
  );
}

/** `path` as the disk spells it: the deepest existing folder resolved, the missing rest appended. */
function onDisk(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (error) {
    const parent = dirname(path);
    if (errno(error) !== "ENOENT" || parent === path) throw error;
    return join(onDisk(parent), basename(path));
  }
}

function ownerId(): number {
  if (typeof process.getuid !== "function")
    throw new Error("private state requires a platform with user-owned file checks");
  return process.getuid();
}

function privateDirectory(path: string): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new TypeError(`private state path is not a directory: ${path}`);
  if (stat.uid !== ownerId() || (stat.mode & 0o077) !== 0)
    throw new TypeError(`private state directory must be owner-owned and mode 0700: ${path}`);
}

function ensureDirectories(path: string): void {
  const resolved = absolute(path, "private state directory");
  const parts = resolved.slice(1).split(sep).filter(Boolean);
  let current: string = sep;
  for (const part of parts) {
    current = join(current, part);
    try {
      lstatSync(current);
    } catch (error) {
      if (errno(error) !== "ENOENT") throw error;
      mkdirSync(current, DIRECTORY_MODE);
    }
    const stat = lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new TypeError(`private state path traverses a non-directory: ${current}`);
  }
  privateDirectory(resolved);
}

export function openPrivateSubdirectory(
  stateDirectory: string,
  workspaceDirectory: string,
  name: string,
): string {
  const state = absolute(stateDirectory, "state directory");
  // The native realpath spells each name as the disk does: on a case-insensitive disk `~/proj/.x`
  // is inside `~/Proj`, and a plain string compare would let secrets land in the workspace.
  const workspace = realpathSync.native(absolute(workspaceDirectory, "workspace directory"));
  if (inside(workspace, onDisk(state)))
    throw new TypeError("private state directory must be outside the workspace");
  if (!/^[a-z][a-z0-9-]*$/u.test(name)) throw new TypeError("invalid private state area");
  ensureDirectories(state);
  const area = join(state, name);
  try {
    mkdirSync(area, DIRECTORY_MODE);
  } catch (error) {
    if (errno(error) !== "EEXIST") throw error;
  }
  privateDirectory(area);
  return area;
}

function privateRegularStat(path: string, stat: Stats): void {
  if (!stat.isFile() || stat.uid !== ownerId() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0)
    throw new TypeError(`private state file must be owner-owned regular mode 0600: ${path}`);
}

function privateRegularFile(path: string, fd: number): Stats {
  const stat = fstatSync(fd);
  privateRegularStat(path, stat);
  return stat;
}

function readPrivateBytes(path: string, maxBytes: number): Buffer | undefined {
  privateDirectory(dirname(path));
  let fd: number;
  try {
    // Nonblocking open lets a substituted FIFO reach the regular-file refusal.
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    if (errno(error) === "ENOENT") return undefined;
    throw error;
  }
  try {
    const stat = privateRegularFile(path, fd);
    if (stat.size > maxBytes) throw new RangeError(`private state file exceeds ${maxBytes} bytes`);
    const bytes = readFileSync(fd);
    if (bytes.length > maxBytes)
      throw new RangeError(`private state file exceeds ${maxBytes} bytes`);
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function readPrivateUtf8(path: string, maxBytes: number): string | undefined {
  const bytes = readPrivateBytes(path, maxBytes);
  if (bytes === undefined) return undefined;
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes))
    throw new PrivateTextError("private state is not valid UTF-8");
  return text;
}

export function readPrivateJson(path: string, maxBytes: number): unknown {
  const text = readPrivateUtf8(path, maxBytes);
  if (text === undefined) return undefined;
  return JSON.parse(text) as unknown;
}

function existingPrivateTarget(path: string): void {
  privateDirectory(dirname(path));
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new TypeError(`private state target is not a regular file: ${path}`);
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      privateRegularFile(path, fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (errno(error) !== "ENOENT") throw error;
  }
}

/** onPublished runs at rename, before cleanup that may still fail. */
export function writePrivateJsonAtomic(
  path: string,
  value: unknown,
  maxBytes: number,
  onPublished?: () => void,
): void {
  privateDirectory(dirname(path));
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError("private state must be JSON-compatible");
  const bytes = Buffer.from(`${serialized}\n`, "utf8");
  if (bytes.length > maxBytes) throw new RangeError(`private state file exceeds ${maxBytes} bytes`);
  const temporary = `${path}.tmp-${randomBytes(12).toString("hex")}`;
  let fd: number | undefined;
  let operationError: unknown;
  let operationFailed = false;
  try {
    fd = openSync(
      temporary,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      FILE_MODE,
    );
    chmodSync(temporary, FILE_MODE);
    writeFileSync(fd, bytes);
    closeSync(fd);
    fd = undefined;
    existingPrivateTarget(path);
    // Atomic rename publishes complete JSON; power-loss durability is not promised.
    renameSync(temporary, path);
    onPublished?.();
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  let cleanupError: unknown;
  let cleanupFailed = false;
  if (fd !== undefined) {
    try {
      closeSync(fd);
    } catch (error) {
      cleanupFailed = true;
      cleanupError = error;
    }
  }
  try {
    unlinkSync(temporary);
  } catch (error) {
    if (errno(error) !== "ENOENT" && !cleanupFailed) {
      cleanupFailed = true;
      cleanupError = error;
    }
  }
  if (operationFailed) throw operationError;
  if (cleanupFailed) throw cleanupError;
}

function reconcileDeadLock(lock: string, onDeadOwner?: () => void): void {
  const bytes = readPrivateBytes(lock, 256);
  if (!bytes) throw new PrivateFileBusyError();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new PrivateFileBusyError();
  }
  if (
    !isRecord(parsed) ||
    typeof parsed["pid"] !== "number" ||
    !Number.isSafeInteger(parsed["pid"]) ||
    parsed["pid"] <= 0 ||
    typeof parsed["token"] !== "string" ||
    !/^[a-f0-9]{32}$/u.test(parsed["token"])
  )
    throw new PrivateFileBusyError();
  const owner = { pid: parsed["pid"], token: parsed["token"] };
  let alive = true;
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    // PID reuse and permission failures are deliberately treated as live/unknown.
    alive = errno(error) !== "ESRCH";
  }
  if (alive) throw new PrivateFileBusyError(owner.pid);
  const guard = `${lock}.reap-${owner.token}`;
  let fd: number;
  try {
    fd = openSync(guard, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, FILE_MODE);
  } catch (error) {
    if (errno(error) === "EEXIST") throw new PrivateFileBusyError();
    throw error;
  }
  try {
    // Serialize reclaimers of this exact dead owner, never unlink a replacement lock.
    if (!readPrivateBytes(lock, 256)?.equals(bytes)) throw new PrivateFileBusyError();
    onDeadOwner?.();
    unlinkSync(lock);
  } finally {
    closeSync(fd);
    unlinkSync(guard);
  }
}

export interface PrivateFileLease {
  release(): void;
}

export function acquirePrivateFileLock(path: string, onDeadOwner?: () => void): PrivateFileLease {
  privateDirectory(dirname(path));
  const lock = `${path}.lock`;
  const token = JSON.stringify({ pid: process.pid, token: randomBytes(16).toString("hex") });
  let fd: number;
  try {
    fd = openSync(
      lock,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      FILE_MODE,
    );
  } catch (error) {
    if (errno(error) !== "EEXIST") throw error;
    reconcileDeadLock(lock, onDeadOwner);
    try {
      fd = openSync(
        lock,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
        FILE_MODE,
      );
    } catch (retryError) {
      if (errno(retryError) === "EEXIST") throw new PrivateFileBusyError();
      throw retryError;
    }
  }
  let failure: unknown;
  try {
    chmodSync(lock, FILE_MODE);
    writeFileSync(fd, token, "utf8");
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    closeSync(fd);
    if (failure !== undefined) {
      try {
        unlinkSync(lock);
      } catch {
        // Preserve the lock initialization failure.
      }
    }
  }

  return {
    release() {
      try {
        const bytes = readPrivateBytes(lock, 256);
        if (bytes?.toString("utf8") === token) unlinkSync(lock);
      } catch (error) {
        // A lock whose file or folder is gone is already released, and nothing waits on it.
        if (errno(error) !== "ENOENT") throw error;
      }
    },
  };
}

export function withPrivateFileLock<T>(path: string, action: () => T): T {
  const lease = acquirePrivateFileLock(path);
  let result!: T;
  let actionError: unknown;
  let actionFailed = false;
  try {
    result = action();
  } catch (error) {
    actionFailed = true;
    actionError = error;
  }

  let cleanupError: unknown;
  try {
    lease.release();
  } catch (error) {
    cleanupError = error;
  }
  if (actionFailed) throw actionError;
  if (cleanupError !== undefined) throw cleanupError;
  return result;
}

export function listPrivateJsonFiles(directory: string): readonly string[] {
  privateDirectory(directory);
  const files: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink())
      throw new TypeError(`private state cannot contain symlinks: ${path}`);
    if (!stat.isFile()) throw new TypeError(`private state contains an unsupported entry: ${path}`);
    // The lstat above already describes this entry, so listing checks it instead of opening every
    // file. Listing reads no content; readPrivateBytes rechecks the descriptor it actually reads.
    if (name.endsWith(".json")) {
      privateRegularStat(path, stat);
      files.push(path);
      continue;
    }
    if (
      name.endsWith(".json.lock") ||
      /\.json\.lock\.reap-[a-f0-9]{32}$/u.test(name) ||
      /\.json\.tmp-[a-f0-9]{24}$/u.test(name)
    ) {
      privateRegularStat(path, stat);
      continue;
    }
    throw new TypeError(`private state contains an unsupported entry: ${path}`);
  }
  return files.toSorted();
}

import {
  accessProblem,
  accessRule,
  isUnrefusedLink,
  makePrivateDirectory,
  runWindowsPowerShell,
} from "../../../protocol/src/private-access.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

const FILE_MODE = 0o600;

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

/**
 * Why SyPi cannot work in `workspace`: the state directory lies inside it, where the agent could
 * read and change it. Undefined when the two are apart. Both must be absolute paths.
 */
export function stateInsideWorkspace(
  stateDirectory: string,
  workspaceDirectory: string,
): string | undefined {
  // The native realpath spells each name as the disk does: on a case-insensitive disk `~/proj/.x`
  // is inside `~/Proj`, and a plain string compare would let secrets land in the workspace.
  const workspace = realpathSync.native(workspaceDirectory);
  return inside(workspace, onDisk(stateDirectory))
    ? `SyPi cannot work in ${workspace} because that folder holds its own data (${stateDirectory}); go into a project folder and start it there`
    : undefined;
}

function privateDirectory(path: string): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new TypeError(`private state path is not a directory: ${path}`);
  if (accessProblem(path, stat) !== undefined)
    throw new TypeError(
      `private state directory must be owner-owned and ${accessRule("0700")}: ${path}`,
    );
}

function ensureDirectories(path: string): void {
  const resolved = absolute(path, "private state directory");
  let current = parse(resolved).root;
  const parts = resolved.slice(current.length).split(sep).filter(Boolean);
  for (const part of parts) {
    current = join(current, part);
    try {
      lstatSync(current);
    } catch (error) {
      if (errno(error) !== "ENOENT") throw error;
      makePrivateDirectory(current);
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
  const refusal = stateInsideWorkspace(state, absolute(workspaceDirectory, "workspace directory"));
  if (refusal !== undefined) throw new TypeError(refusal);
  if (!/^[a-z][a-z0-9-]*$/u.test(name)) throw new TypeError("invalid private state area");
  ensureDirectories(state);
  const area = join(state, name);
  try {
    makePrivateDirectory(area);
  } catch (error) {
    if (errno(error) !== "EEXIST") throw error;
  }
  privateDirectory(area);
  return area;
}

/** A lock keeps a second name between its publication and the removal of its temporary one. */
function privateRegularStat(path: string, stat: Stats, lock = false): void {
  const linked = lock ? stat.nlink > 2 : stat.nlink !== 1;
  if (!stat.isFile() || linked || accessProblem(path, stat) !== undefined)
    throw new TypeError(
      `private state file must be owner-owned regular ${accessRule("0600")}: ${path}`,
    );
}

function privateRegularFile(path: string, fd: number, lock = false): Stats {
  const stat = fstatSync(fd);
  privateRegularStat(path, stat, lock);
  return stat;
}

function readPrivateBytes(path: string, maxBytes: number, lock = false): Buffer | undefined {
  privateDirectory(dirname(path));
  if (isUnrefusedLink(path)) throw new TypeError(`private state cannot contain symlinks: ${path}`);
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
    const stat = privateRegularFile(path, fd, lock);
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

/**
 * The kernel's own record of when a process started, which a step of the wall clock does not move:
 * boot id and start ticks on Linux, the stored start time on macOS. Undefined elsewhere (Windows
 * start times are compared as numbers below) and where it cannot be asked.
 */
function processStartIdentity(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // Field 22; the fields are counted after the name, which may hold spaces.
      const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return ticks === undefined ? undefined : `${boot}:${ticks}`;
    }
    if (process.platform === "darwin") {
      const { stdout } = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        env: { LC_ALL: "C", TZ: "UTC" },
      });
      return stdout?.trim() || undefined;
    }
  } catch {
    // Unknown: the start times are compared instead.
  }
  return undefined;
}

let ownStart: { readonly identity: string | undefined } | undefined;

const lockToken = (): string => {
  ownStart ??= { identity: processStartIdentity(process.pid) };
  return JSON.stringify({
    pid: process.pid,
    token: randomBytes(16).toString("hex"),
    startedAt: Math.round(Date.now() - process.uptime() * 1000),
    ...(ownStart.identity === undefined ? {} : { start: ownStart.identity }),
  });
};

/** A process starting this much after a lock's owner did is another one that was given its id. */
const REUSED_PID_MARGIN_MS = 60_000;
const sameProcess = new Set<string>();

const WINDOWS_START_SCRIPT = `
$started = [System.Diagnostics.Process]::GetProcessById([int]$env:SYPI_PROCESS_ID).StartTime
[System.DateTimeOffset]::new($started).ToUnixTimeMilliseconds()
`;

function windowsProcessStartedAt(pid: number): number | undefined {
  try {
    const output = runWindowsPowerShell(WINDOWS_START_SCRIPT, { SYPI_PROCESS_ID: String(pid) });
    return /^\d+$/u.test(output.trim()) ? Number(output.trim()) : undefined;
  } catch {
    // Unknown keeps the lock, which is the safe answer.
    return undefined;
  }
}

/** When a process started; undefined where that cannot be asked. */
function processStartedAt(pid: number): number | undefined {
  if (process.platform === "win32") return windowsProcessStartedAt(pid);
  const { stdout } = spawnSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8" });
  const match = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/u.exec(stdout ?? "");
  if (!match) return undefined;
  const [, days = 0, hours = 0, minutes = 0, seconds = 0] = match;
  return (
    Date.now() -
    (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000
  );
}

/**
 * Whether the process a lock names still holds it: "same" when its start time matches the recorded
 * one, "unknown" when it is alive and that cannot be compared (an older lock, another user's process).
 */
export function lockOwnerState(
  pid: number,
  startedAt: unknown,
  start?: unknown,
): "dead" | "same" | "unknown" {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (errno(error) === "ESRCH") return "dead";
  }
  if (typeof startedAt !== "number") return "unknown";
  const key = `${pid}:${startedAt}`;
  if (sameProcess.has(key)) return "same";
  if (typeof start === "string") {
    const identity = processStartIdentity(pid);
    if (identity === undefined) return "unknown";
    if (identity !== start) return "dead";
    sameProcess.add(key);
    return "same";
  }
  const started = processStartedAt(pid);
  if (started === undefined) return "unknown";
  if (started - startedAt > REUSED_PID_MARGIN_MS) return "dead";
  sameProcess.add(key);
  return "same";
}

/** Publishes a fully written lock, so none is ever seen half-made; false when one is there. */
function publishLock(lock: string, token: string): boolean {
  const temporary = `${lock}.tmp-${randomBytes(12).toString("hex")}`;
  const fd = openSync(
    temporary,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
    FILE_MODE,
  );
  try {
    try {
      chmodSync(temporary, FILE_MODE);
      writeFileSync(fd, token, "utf8");
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, lock);
      return true;
    } catch (error) {
      if (errno(error) !== "EEXIST") throw error;
      return false;
    }
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // A leftover name is harmless; throwing here would strand a lock this process now holds.
    }
  }
}

function takeLock(lock: string, token: string, onDeadOwner?: () => void): void {
  if (publishLock(lock, token)) return;
  reconcileDeadLock(lock, onDeadOwner);
  if (!publishLock(lock, token)) throw new PrivateFileBusyError();
}

function releaseLock(lock: string, token: string): void {
  const bytes = readPrivateBytes(lock, 256, true);
  if (bytes?.toString("utf8") === token) unlinkSync(lock);
}

function reconcileDeadLock(lock: string, onDeadOwner?: () => void): void {
  const bytes = readPrivateBytes(lock, 256, true);
  if (!bytes) throw new PrivateFileBusyError();
  // Nothing publishes an empty lock now; one is left by an owner that died before writing it.
  let generation = "0".repeat(32);
  if (bytes.length > 0) {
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
    if (lockOwnerState(owner.pid, parsed["startedAt"], parsed["start"]) !== "dead")
      throw new PrivateFileBusyError(owner.pid);
    generation = owner.token;
  }
  // The guard is itself a lock, so one left by a dead reclaimer is reclaimed the same way.
  const guard = `${lock}.reap-${generation}`;
  const token = lockToken();
  takeLock(guard, token);
  try {
    // Serialize reclaimers of this exact dead owner, never unlink a replacement lock.
    if (!readPrivateBytes(lock, 256, true)?.equals(bytes)) throw new PrivateFileBusyError();
    onDeadOwner?.();
    unlinkSync(lock);
  } finally {
    releaseLock(guard, token);
  }
}

export interface PrivateFileLease {
  release(): void;
}

export function acquirePrivateFileLock(path: string, onDeadOwner?: () => void): PrivateFileLease {
  privateDirectory(dirname(path));
  const lock = `${path}.lock`;
  const token = lockToken();
  takeLock(lock, token, onDeadOwner);
  return {
    release() {
      try {
        releaseLock(lock, token);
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
  return listPrivateJsonEntries(directory).map((entry) => entry.path);
}

/** The same listing with each file's checked `lstat`, so a reader can tell an unchanged file. */
export function listPrivateJsonEntries(
  directory: string,
): readonly { readonly path: string; readonly stat: Stats }[] {
  privateDirectory(directory);
  const files: { path: string; stat: Stats }[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    // Lock and temporary files come and go while another process works here.
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink())
      throw new TypeError(`private state cannot contain symlinks: ${path}`);
    if (!stat.isFile()) throw new TypeError(`private state contains an unsupported entry: ${path}`);
    // The lstat above already describes this entry, so listing checks it instead of opening every
    // file. Listing reads no content; readPrivateBytes rechecks the descriptor it actually reads.
    if (name.endsWith(".json")) {
      privateRegularStat(path, stat);
      files.push({ path, stat });
      continue;
    }
    const lock = /\.json\.lock(?:\.reap-[a-f0-9]{32})*(?:\.tmp-[a-f0-9]{24})?$/u.test(name);
    if (lock || /\.json\.tmp-[a-f0-9]{24}$/u.test(name)) {
      privateRegularStat(path, stat, lock);
      continue;
    }
    throw new TypeError(`private state contains an unsupported entry: ${path}`);
  }
  return files.toSorted((left, right) => (left.path < right.path ? -1 : 1));
}

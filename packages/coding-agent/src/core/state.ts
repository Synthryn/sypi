/**
 * Package-owned, crash-safe JSON state I/O. `readJsonState`
 * reuses the last-known-good on a corrupt read instead of silently resetting;
 * `updateJsonState` locks (`mkdir`, dependency-free) around read-modify-write.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Static, TSchema } from "typebox";
import { Check } from "typebox/value";
import { sypiHome } from "./paths.ts";

export interface ReadJsonStateOptions {
  /**
   * Called at most once per corruption episode; wire to `ctx.ui.notify`.
   * Omit for regenerable caches, where a corrupt file is simply a miss.
   */
  onCorrupt?: (message: string) => void;
  /** Friendly name for the file in the notice (defaults to the path). */
  label?: string;
}

/**
 * Last value successfully read (or written) for a path, so a transient
 * corrupt read returns the live value rather than the default.
 */
const lastGood = new Map<string, unknown>();
/** Paths already notified about, so a persistently-corrupt file nags only once. */
const notifiedCorrupt = new Set<string>();

/** Drop all in-process caches (tests). */
export function resetStateCache(): void {
  lastGood.clear();
  notifiedCorrupt.clear();
}

function surfaceCorrupt(
  path: string,
  reusedLastGood: boolean,
  options?: ReadJsonStateOptions,
): void {
  if (options?.onCorrupt === undefined) return; // caller opted into silent recovery
  if (notifiedCorrupt.has(path)) return; // one notice per corruption episode
  notifiedCorrupt.add(path);
  const label = options.label ?? path;
  options.onCorrupt(
    reusedLastGood
      ? `state file ${label} unreadable — kept last known good`
      : `state file ${label} unreadable — reset to default`,
  );
}

/**
 * Read and Typebox-validate a JSON state file. Absent yields the default
 * silently; corrupt/invalid reuses the last-known-good and, when `onCorrupt`
 * is wired, surfaces one notice instead of silently resetting.
 */
export function readJsonState<S extends TSchema>(
  path: string,
  schema: S,
  fallback: Static<S>,
  options?: ReadJsonStateOptions,
): Static<S>;
export function readJsonState<S extends TSchema>(
  path: string,
  schema: S,
  fallback: Static<S> | undefined,
  options?: ReadJsonStateOptions,
): Static<S> | undefined;
export function readJsonState<S extends TSchema>(
  path: string,
  schema: S,
  fallback: Static<S> | undefined,
  options?: ReadJsonStateOptions,
): Static<S> | undefined {
  const remembered = (): Static<S> | undefined =>
    (lastGood.has(path) ? lastGood.get(path) : fallback) as Static<S> | undefined;

  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    // Absent file (ENOENT) is a first run OR a deletion, not corruption — the
    // fallback is the honest answer (a deleted enable-flag is off, not its stale
    // last-known value). last-known-good is reserved for present-but-corrupt reads.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    surfaceCorrupt(path, lastGood.has(path), options);
    return remembered();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Present but unparseable — a partial write caught mid-truncate.
    surfaceCorrupt(path, lastGood.has(path), options);
    return remembered();
  }

  if (!Check(schema, parsed)) {
    surfaceCorrupt(path, lastGood.has(path), options);
    return remembered();
  }

  // Keep cache independent from the object returned to callers; corruption
  // recovery must reflect persisted bytes, not a later in-memory mutation.
  lastGood.set(path, structuredClone(parsed));
  notifiedCorrupt.delete(path); // healthy read ends the episode
  return parsed as Static<S>;
}

const LOCK_TIMEOUT_MS = 2_000;
const LOCK_RETRY_MS = 15;
/** Owner-only: state files hold ids, selections and tokens, and are single-user by design. */
const STATE_MODE = 0o600;
/** Name of the identity stamp written inside a held lock directory. */
const LOCK_STAMP_FILE = "owner";
// A shared buffer backs a synchronous, dependency-free sleep between lock tries.
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

/**
 * Does the lock still carry this writer's stamp? Identity has to live inside
 * the lock: a stat of the directory cannot tell ours from a replacement made
 * after external recovery removed it, because a filesystem that recycles inode
 * numbers (ext4) hands the replacement the same dev/ino and both operations
 * can land in one timestamp granule.
 */
function stampedBy(stamp: string, token: string): boolean {
  try {
    const stat = lstatSync(stamp);
    // A replacement is free to put anything at this name; only read a plain file.
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    return readFileSync(stamp, "utf8") === token;
  } catch {
    return false;
  }
}

function sameDirectory(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

interface TrustedParents {
  readonly directories: readonly { readonly path: string; readonly stat: Stats }[];
}

function stateWriteError(message: string): Error {
  return new Error(`state write refused: ${message}`);
}

function ownerUid(): number {
  if (typeof process.getuid !== "function") {
    throw stateWriteError("same-owner state writes are unsupported on this platform");
  }
  return process.getuid();
}

function boundStateParents(path: string): TrustedParents {
  const root = resolve(sypiHome());
  const target = resolve(path);
  const inside = relative(root, target);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw stateWriteError(`path is outside sypi state: ${path}`);
  }

  const owner = ownerUid();
  const parent = dirname(target);
  const directories: { path: string; stat: Stats }[] = [];
  let current = root;
  const segments = relative(root, parent);
  const parts = segments === "" ? [] : segments.split(sep);
  for (const segment of ["", ...parts]) {
    if (segment !== "") current = `${current}${sep}${segment}`;
    let stat: Stats;
    try {
      mkdirSync(current, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw stateWriteError(`state parent is unavailable: ${current} (${String(error)})`);
      }
    }
    try {
      stat = lstatSync(current);
    } catch (error) {
      throw stateWriteError(`state parent is unavailable: ${current} (${String(error)})`);
    }
    if (!stat.isDirectory() || stat.uid !== owner) {
      throw stateWriteError(`state parent is not a same-owner directory: ${current}`);
    }
    directories.push({ path: current, stat });
  }
  return { directories };
}

function verifyBoundParents(bound: TrustedParents): void {
  for (const directory of bound.directories) {
    try {
      if (!sameDirectory(directory.stat, lstatSync(directory.path))) {
        throw stateWriteError(`state parent changed during write: ${directory.path}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("state write refused:")) throw error;
      throw stateWriteError(`state parent changed during write: ${directory.path}`);
    }
  }
}

/**
 * Run `body` while holding a `mkdir`-based lock on `path` (atomic
 * create-or-fail across processes). Contention fails closed: age cannot
 * distinguish a crashed process from a paused live writer.
 */
function withLock<T>(path: string, body: (parents: TrustedParents) => T): T {
  const lock = `${path}.lock`;
  const stamp = join(lock, LOCK_STAMP_FILE);
  const token = `${process.pid}.${randomUUID()}`;
  const parents = boundStateParents(path);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        throw new Error(`state lock remained held: ${lock}`, { cause: error });
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }
  let stamped = false;
  try {
    writeFileSync(stamp, token, { flag: "wx", mode: STATE_MODE });
    stamped = true;
    verifyBoundParents(parents);
    return body(parents);
  } finally {
    try {
      // Remove only a lock still carrying this writer's stamp, so a replacement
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

function writeAtomic(path: string, value: unknown, parents: TrustedParents): void {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  let fd: number | undefined;
  let created = false;
  try {
    // A fresh exclusive leaf refuses a linked staging path; an older crash-left
    // leaf is never opened, reused, or allowed to block a later write.
    verifyBoundParents(parents);
    fd = openSync(tmp, "wx", STATE_MODE);
    created = true;
    const serialized = JSON.stringify(value, null, 2);
    writeFileSync(fd, `${serialized}\n`);
    closeSync(fd);
    fd = undefined;
    verifyBoundParents(parents);
    renameSync(tmp, path);
    lastGood.set(path, serialized === undefined ? undefined : JSON.parse(serialized));
    notifiedCorrupt.delete(path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (created) rmSync(tmp, { force: true });
  }
}

/**
 * Replace a state file wholesale, atomically, under the lock. Use when the
 * caller already holds the full next value; `updateJsonState` derives it.
 */
export function writeJsonState(path: string, value: unknown): void {
  withLock(path, (parents) => {
    writeAtomic(path, value, parents);
  });
}

/**
 * Read-modify-write a state file with the whole cycle under the lock, so
 * two concurrent agents editing the same file can't lose each other's change.
 */
export function updateJsonState<S extends TSchema>(
  path: string,
  schema: S,
  fallback: Static<S>,
  mutate: (current: Static<S>) => Static<S>,
  options?: ReadJsonStateOptions,
): Static<S> {
  return withLock(path, (parents) => {
    const next = mutate(readJsonState(path, schema, fallback, options));
    writeAtomic(path, next, parents);
    return next;
  });
}

/**
 * sypi-core/state — honest, crash-safe JSON state I/O. `readJsonState`
 * reuses the last-known-good on a corrupt read instead of silently resetting;
 * `updateJsonState` locks (`mkdir`, dependency-free) around read-modify-write.
 */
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
import { dirname } from "node:path";
import type { Static, TSchema } from "typebox";
import { Check } from "typebox/value";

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
// A shared buffer backs a synchronous, dependency-free sleep between lock tries.
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

function sameLock(a: Stats, b: Stats): boolean {
  return (
    a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs && a.birthtimeMs === b.birthtimeMs
  );
}

/**
 * Run `body` while holding a `mkdir`-based lock on `path` (atomic
 * create-or-fail across processes). Contention fails closed: age cannot
 * distinguish a crashed process from a paused live writer.
 */
function withLock<T>(path: string, body: () => T): T {
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let held = false;
  let heldLock: Stats | undefined;
  for (;;) {
    try {
      mkdirSync(lock);
      heldLock = lstatSync(lock);
      held = true;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        throw new Error(`state lock remained held: ${lock}`, { cause: error });
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }
  try {
    return body();
  } finally {
    if (held && heldLock !== undefined) {
      try {
        // Do not remove a replacement lock left by external recovery while
        // this writer was still running.
        if (sameLock(heldLock, lstatSync(lock))) rmdirSync(lock);
      } catch {
        // External cleanup may have removed a crashed process's lock.
      }
    }
  }
}

/** Owner-only: state files hold ids, selections and tokens, and are single-user by design. */
const STATE_MODE = 0o600;

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  let fd: number | undefined;
  let created = false;
  try {
    // A fresh exclusive leaf refuses a linked staging path; an older crash-left
    // leaf is never opened, reused, or allowed to block a later write.
    fd = openSync(tmp, "wx", STATE_MODE);
    created = true;
    const serialized = JSON.stringify(value, null, 2);
    writeFileSync(fd, `${serialized}\n`);
    closeSync(fd);
    fd = undefined;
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
  withLock(path, () => {
    writeAtomic(path, value);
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
  return withLock(path, () => {
    const next = mutate(readJsonState(path, schema, fallback, options));
    writeAtomic(path, next);
    return next;
  });
}

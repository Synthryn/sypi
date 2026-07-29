/**
 * sypi-core/state — honest, crash-safe JSON state I/O. `readJsonState`
 * reuses the last-known-good on a corrupt read instead of silently resetting;
 * `updateJsonState` locks (`mkdir`, dependency-free) around read-modify-write.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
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

  lastGood.set(path, parsed);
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

/**
 * Run `body` while holding a `mkdir`-based lock on `path` (atomic
 * create-or-fail across processes). A stale lock from a crashed holder is
 * reclaimed after `LOCK_TIMEOUT_MS`, never a permanent deadlock.
 */
function withLock<T>(path: string, body: () => T): T {
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let held = false;
  for (;;) {
    try {
      mkdirSync(lock);
      held = true;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // Reclaim a stale lock instead of spinning forever — a real
      // read-modify-write body never holds longer than the timeout.
      try {
        if (Date.now() - lstatSync(lock).mtimeMs > LOCK_TIMEOUT_MS) {
          rmdirSync(lock);
          continue; // retry immediately
        }
      } catch {
        continue; // lock vanished between attempt and stat — retry
      }
      if (Date.now() >= deadline) break; // genuinely over-contended — proceed unlocked
      sleepSync(LOCK_RETRY_MS);
    }
  }
  try {
    return body();
  } finally {
    if (held) {
      try {
        rmdirSync(lock);
      } catch {
        // lock already removed — nothing to release
      }
    }
  }
}

/** Owner-only: state files hold ids, selections and tokens, and are single-user by design. */
const STATE_MODE = 0o600;

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  // The mode rides on the temp file, and `rename` carries that inode over the
  // destination — so an existing file created at default umask is tightened too.
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: STATE_MODE });
  renameSync(tmp, path);
  lastGood.set(path, value);
  notifiedCorrupt.delete(path);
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

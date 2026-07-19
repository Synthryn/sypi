/**
 * jardopi-core/state — honest, crash-safe JSON state I/O (T-202).
 *
 * Two fragilities this retires, generalized from the last-known-good pattern in
 * `profile.ts` (T-161):
 *
 *  1. Silent self-heal on read. A file caught mid-write by another session or a
 *     worktree subagent parses as garbage; the old hand-rolled `catch → default`
 *     sites quietly reset to an empty/default value, so a live setting (active
 *     profile, armed queue, saved effort) vanished without a trace. `readJsonState`
 *     instead reuses the last value it read successfully in-process and — when the
 *     caller wires `onCorrupt` — surfaces exactly one notice. Never silent.
 *
 *  2. Clobbered writes. Two agents doing read-modify-write on the same per-profile
 *     file both read the old contents and the second write drops the first's
 *     change (lost update). `updateJsonState` runs the whole read-modify-write
 *     under a filesystem lock and writes via temp-file + rename, so a reader never
 *     sees a torn file and concurrent writers serialize.
 *
 * Dependency-free by design (L7): the lock is a `mkdir` (atomic create-or-fail
 * across processes), not `proper-lockfile`; the atomic write is temp + rename,
 * not `write-file-atomic`.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Static, TSchema } from "typebox";
import { Check } from "typebox/value";

/** Options controlling how a corrupt read is surfaced. */
export interface ReadJsonStateOptions {
  /**
   * Called at most once per corruption episode with a human-readable message —
   * wire it to `ctx.ui.notify(msg, "warning")`. Omit it for regenerable caches,
   * where a corrupt file is simply a miss and a re-fetch is the correct, silent
   * recovery. The single-fire is reset once the file reads cleanly again.
   */
  onCorrupt?: (message: string) => void;
  /** Friendly name for the file in the notice (defaults to the path). */
  label?: string;
}

/**
 * Last value successfully read (or written) for a path, kept in-process so a
 * transient corrupt read returns the live value rather than the default. Keyed
 * by absolute path, so a different `PI_CODING_AGENT_DIR` (e.g. between tests)
 * never leaks state across homes.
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
 * Read and Typebox-validate a JSON state file. A genuinely absent file is a
 * first run and yields the default silently. A present-but-corrupt or
 * schema-invalid file reuses the last value read in-process (else the default)
 * and, when `onCorrupt` is wired, surfaces one notice instead of silently
 * resetting (T-161 generalized).
 *
 * Pass a concrete `fallback` for a state file with a sensible default; pass
 * `undefined` for a regenerable cache, where absent/corrupt is simply a miss.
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
 * Run `body` while holding a `mkdir`-based lock on `path`. `mkdir` is atomic
 * create-or-fail across processes, so exactly one holder wins; others spin with
 * a short backoff. If a holder crashed and left a stale lock, the wait times out
 * and we proceed best-effort — the temp + rename write is still atomic, so the
 * worst case is a lost update in that rare window, never a torn file or a
 * permanent deadlock.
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
      // Reclaim a stale lock (crashed holder) instead of spinning forever: a
      // real read-modify-write body never holds longer than the timeout, so an
      // older lock is dead. rename stays atomic, so a reclaim race only risks a
      // lost update, never a torn file.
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

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
  lastGood.set(path, value);
  notifiedCorrupt.delete(path);
}

/**
 * Replace a state file wholesale, atomically (temp + rename) under the lock, and
 * refresh the in-process last-known-good. Use when the caller already holds the
 * full next value; use `updateJsonState` when it must be derived from the
 * current contents.
 */
export function writeJsonState(path: string, value: unknown): void {
  withLock(path, () => {
    writeAtomic(path, value);
  });
}

/**
 * Read-modify-write a state file with the whole cycle under the lock, so two
 * concurrent agents editing the same file can't lose each other's change. The
 * read re-validates from disk (last-known-good / `onCorrupt` semantics apply),
 * `mutate` derives the next value, and it is written atomically. Returns the
 * written value.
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

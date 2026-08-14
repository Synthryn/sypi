/**
 * sypi-memory/failures: failure memory.
 *
 * The capture engine remembers durable facts. This module remembers mistakes.
 * It pairs a failed tool call (`tool_result.isError`) with the following fix and
 * stores a terse lesson keyed by a hash of the failing command. In a later
 * session, the exact command receives one short hint before it runs: "this
 * failed before; last time X worked".
 *
 * Standing cost is near zero. Detection is deterministic and uses no LLM. Each
 * `tool_result` normalizes the command, computes a sha256, and updates a Map.
 * Each `tool_call` performs a Map lookup. Pairing and persistence happen once at
 * a session boundary alongside the capture pass. Lessons use a distinct record
 * type in one JSON file under `~/.sypi/memory/`; vector facts remain untouched.
 *
 * The store file is untrusted. Malformed or off-shape entries are dropped on
 * read. Every path is best-effort, and failure memory must not break a tool call
 * or a boundary.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { acquireOwnerLock, releaseOwnerLock } from "./store.js";
/** Max lessons kept per store file; the oldest (by updatedAt) are evicted past this. */
export const MAX_LESSONS = 200;
/** Max tool-call events buffered per session before the oldest are dropped. */
export const MAX_EVENTS = 2000;
/** Error text is trimmed to this many chars: a lesson is a hint, not a log. */
export const ERROR_SNIPPET_MAX = 160;
/** A crashed failure-store writer can be reclaimed after this interval. */
export const FAILURE_LOCK_TTL_MS = 30_000;
/** Marks an injected failure hint so it's recognizable in the transcript. */
export const FAILURE_MARKER = "⟦sypi-memory:failure⟧";
function normalizeWhitespace(text) {
  return text.replace(/\s+/g, " ").trim();
}
/** Deterministic JSON: keys sorted at every level, so hashing is order-stable. */
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value;
  return `{${Object.keys(obj)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(",")}}`;
}
/**
 * The canonical command string for a tool call: the identity we hash and pair on.
 * Bash keys on its `command` (the dominant failing surface); every other tool keys
 * on its whole input, serialized order-stably so argument order can't split a hash.
 */
export function commandKey(toolName, input) {
  if (toolName === "bash" && typeof input === "object" && input !== null) {
    const command = input["command"];
    if (typeof command === "string") return `bash ${normalizeWhitespace(command)}`;
  }
  return `${toolName} ${normalizeWhitespace(stableStringify(input))}`;
}
/** Hash a command key to its store lookup key (truncated sha256, ample, compact). */
export function hashCommand(key) {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}
/** Pull a terse single-line error snippet from a tool result's content parts. */
export function errorSnippet(content) {
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const part of content) {
    if (typeof part === "object" && part !== null) {
      const text = part["text"];
      if (typeof text === "string") parts.push(text);
    }
  }
  return normalizeWhitespace(parts.join(" ")).slice(0, ERROR_SNIPPET_MAX);
}
/**
 * For each success, pairs the earliest still-open failure of the same tool
 * whose command differs (a genuine fix); absent one, the oldest open failure
 * (a transient retry). Unfixed failures return as `unpaired` to re-seed later.
 */
export function pairFailures(events) {
  const open = new Map();
  const lessons = [];
  for (const event of events) {
    const queue = open.get(event.toolName) ?? [];
    if (event.isError) {
      queue.push(event);
      open.set(event.toolName, queue);
      continue;
    }
    if (queue.length === 0) continue;
    const differing = queue.findIndex((failure) => failure.key !== event.key);
    const index = differing === -1 ? 0 : differing;
    const failure = queue[index];
    if (failure === undefined) continue;
    queue.splice(index, 1);
    lessons.push({
      hash: failure.hash,
      command: failure.key,
      error: failure.error,
      fix: event.key,
    });
  }
  const unpaired = [];
  for (const queue of open.values()) unpaired.push(...queue);
  unpaired.sort((a, b) => a.seq - b.seq);
  return { lessons, unpaired };
}
/**
 * The "worked instead" clause is suppressed when the recorded fix equals the
 * failing command itself, since suggesting the identical command is just noise.
 */
export function formatFailureHint(lesson) {
  const cause = lesson.error === "" ? "" : ` (${lesson.error})`;
  const fix =
    lesson.fix === "" || lesson.fix === lesson.command
      ? ""
      : ` Last time, this worked instead: \`${lesson.fix}\`.`;
  return `${FAILURE_MARKER} You're re-running \`${lesson.command}\`, which failed before${cause}.${fix}`;
}
function compositeKey(namespace, hash) {
  return `${namespace}::${hash}`;
}
function isLesson(value) {
  if (typeof value !== "object" || value === null) return false;
  const record = value;
  return (
    typeof record["hash"] === "string" &&
    typeof record["namespace"] === "string" &&
    typeof record["command"] === "string" &&
    typeof record["error"] === "string" &&
    typeof record["fix"] === "string" &&
    typeof record["createdAt"] === "number" &&
    typeof record["updatedAt"] === "number" &&
    typeof record["count"] === "number"
  );
}
function readLessons(path) {
  const map = new Map();
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return map; // no file yet, a fresh store
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return map; // corrupt file, start clean rather than throw
  }
  if (typeof parsed !== "object" || parsed === null) return map;
  const lessons = parsed["lessons"];
  if (!Array.isArray(lessons)) return map;
  for (const entry of lessons) {
    if (isLesson(entry)) map.set(compositeKey(entry.namespace, entry.hash), entry);
  }
  return map;
}
function writeLessons(path, map, beforeCommit) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ version: 1, lessons: [...map.values()] }), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    beforeCommit?.();
    renameSync(tmp, path);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch (cleanupError) {
      throw new Error(`sypi-memory: failure store cleanup failed after ${String(error)}`, {
        cause: cleanupError,
      });
    }
    throw error;
  }
}
/** Trim the store to `max` entries, dropping the least-recently-updated first. */
function evict(map, max) {
  if (map.size <= max) return;
  const ordered = [...map.entries()].toSorted((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (let i = 0; i < ordered.length - max; i += 1) {
    const entry = ordered[i];
    if (entry !== undefined) map.delete(entry[0]);
  }
}
/**
 * The persisted failure-lesson store: a single JSON file, lazily loaded and cached
 * in memory so per-turn lookups are pure Map hits (no per-turn I/O). Recall is by
 * exact command hash within a namespace, no embeddings, no vector search.
 */
export class FailureStore {
  lessons;
  path;
  max;
  options;
  constructor(path, max = MAX_LESSONS, options = {}) {
    this.path = path;
    this.max = max;
    this.options = options;
  }
  load() {
    this.lessons ??= readLessons(this.path);
    return this.lessons;
  }
  /** The stored lesson for a command hash in a namespace, or undefined. */
  lookup(namespace, hash) {
    return this.load().get(compositeKey(namespace, hash));
  }
  /**
   * Merge paired lessons for `namespace`, bumping the count on a repeat, then
   * persist. No-op when there's nothing to record.
   */
  record(namespace, paired, now) {
    if (paired.length === 0) return;
    const lockPath = `${this.path}.lock`;
    const ownerToken = acquireOwnerLock(
      lockPath,
      now,
      this.options.lockTtlMs ?? FAILURE_LOCK_TTL_MS,
      this.options.ownerToken?.(),
    );
    if (ownerToken === undefined) throw new Error("sypi-memory: failure store is busy");
    try {
      // Always reload after taking the lock so two store instances merge the
      // latest committed file instead of overwriting each other's lessons.
      const map = readLessons(this.path);
      for (const item of paired) {
        const key = compositeKey(namespace, item.hash);
        const existing = map.get(key);
        if (existing === undefined) {
          map.set(key, {
            hash: item.hash,
            namespace,
            command: item.command,
            error: item.error,
            fix: item.fix,
            createdAt: now,
            updatedAt: now,
            count: 1,
          });
        } else {
          existing.count += 1;
          existing.updatedAt = now;
          existing.fix = item.fix;
          existing.error = item.error;
        }
      }
      evict(map, this.max);
      writeLessons(this.path, map, this.options.beforeCommit);
      this.lessons = map;
    } finally {
      releaseOwnerLock(lockPath, ownerToken);
    }
  }
  /** Every lesson stored under a namespace (debug / tests). */
  list(namespace) {
    return [...this.load().values()].filter((lesson) => lesson.namespace === namespace);
  }
}

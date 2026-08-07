/**
 * Persisted summaries for the session list. Listing reads every byte of every
 * session file, because the message count and the last activity time are only
 * knowable from the whole file. Session files are append-only, so a file whose
 * size and mtime are what they were last time has the summary it had last time
 * and does not need to be read again.
 *
 * Derived data, and only derived data: a missing, unreadable, or hand-deleted
 * cache costs one slow listing and never a wrong answer. The home mirrors
 * `core/paths` — this tree cannot import the shared core.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "../config.ts";

const STATE_DIR_NAME = "sypi";

/** Bumped when the record shape changes; an older file is discarded, not migrated. */
const CACHE_VERSION = 1;

/** A record not confirmed for this long is dropped — a deleted session never comes back. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Everything a listing needs from a session file, with no message bodies. */
export interface SessionSummary {
  id: string;
  cwd: string;
  name?: string;
  parentSessionPath?: string;
  /** Header timestamp, epoch ms. */
  createdMs: number;
  /** Last activity, epoch ms. */
  modifiedMs: number;
  messageCount: number;
  firstMessage: string;
}

interface CacheRecord extends SessionSummary {
  /** Identity of the bytes this summary was read from. */
  mtimeMs: number;
  size: number;
  /** When a listing last confirmed the file, epoch ms. */
  seen: number;
}

interface CacheFile {
  version: number;
  records: Record<string, CacheRecord>;
}

let records: Map<string, CacheRecord> | undefined;
let loadedFrom: string | undefined;
let dirty = false;

/** `<agent>/sypi/cache/sessions.json` — one file, beside the transpile cache. */
export function sessionSummaryCachePath(): string {
  return join(getAgentDir(), STATE_DIR_NAME, "cache", "sessions.json");
}

function load(path: string): Map<string, CacheRecord> {
  if (records && loadedFrom === path) return records;
  const loaded = new Map<string, CacheRecord>();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as CacheFile;
    if (parsed?.version === CACHE_VERSION && parsed.records) {
      for (const [file, record] of Object.entries(parsed.records)) {
        if (record && typeof record.mtimeMs === "number" && typeof record.size === "number") {
          loaded.set(file, record);
        }
      }
    }
  } catch {
    // absent, unreadable, or from an older shape — start empty, cost one slow listing
  }
  records = loaded;
  loadedFrom = path;
  dirty = false;
  return loaded;
}

/** A `seen` this stale is persisted on the next flush; fresher refreshes stay in memory. */
const SEEN_WRITE_SLACK_MS = 24 * 60 * 60 * 1000;

/** The stored summary for these exact bytes, or undefined when the file changed. */
export function lookupSessionSummary(
  filePath: string,
  mtimeMs: number,
  size: number,
): SessionSummary | undefined {
  const record = load(sessionSummaryCachePath()).get(filePath);
  if (!record || record.mtimeMs !== mtimeMs || record.size !== size) return undefined;
  const now = Date.now();
  if (now - record.seen > SEEN_WRITE_SLACK_MS) dirty = true;
  record.seen = now;
  return record;
}

/** Store a summary just read from disk. Held in memory until {@link flushSessionSummaries}. */
export function recordSessionSummary(
  filePath: string,
  mtimeMs: number,
  size: number,
  summary: SessionSummary,
): void {
  if (!Number.isFinite(summary.createdMs) || !Number.isFinite(summary.modifiedMs)) return;
  load(sessionSummaryCachePath()).set(filePath, { ...summary, mtimeMs, size, seen: Date.now() });
  dirty = true;
}

/**
 * Write the cache out, once, after a listing pass. Atomic via rename, so a
 * concurrent reader sees either the old file or the new one; a failed write is
 * swallowed because a cache that cannot be saved must not break a listing.
 */
export function flushSessionSummaries(): void {
  const path = sessionSummaryCachePath();
  if (!dirty || !records || loadedFrom !== path) return;
  const cutoff = Date.now() - RETENTION_MS;
  const kept: Record<string, CacheRecord> = {};
  for (const [file, record] of records) {
    if (record.seen >= cutoff) kept[file] = record;
  }
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      temp,
      JSON.stringify({ version: CACHE_VERSION, records: kept } satisfies CacheFile),
    );
    renameSync(temp, path);
    dirty = false;
  } catch {
    try {
      if (existsSync(temp)) unlinkSync(temp);
    } catch {
      // nothing left to do; the next flush overwrites it
    }
  }
}

/** Drop the in-memory cache. For tests, which move the agent directory under it. */
export function resetSessionSummaryCache(): void {
  records = undefined;
  loadedFrom = undefined;
  dirty = false;
}

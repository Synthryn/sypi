/**
 * jardopi-swagger/store — the normalized-doc cache (L3: global state, never a repo).
 *
 * A loaded spec is parsed once and cached at `~/.pi/agent/jardopi/swagger/` keyed
 * by a hash of its source (url or path). The cache holds the etag for conditional
 * refetches and a fetch timestamp for the TTL. A `current` pointer records the
 * last-loaded key so the query ops know which spec to read without repeating the
 * source on every call.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";

/** A cached, normalized 3.1 spec plus the metadata needed to refresh it. */
export interface CacheEntry {
  source: string;
  etag?: string;
  fetchedAt: number;
  sourceVersion: string;
  warnings: string[];
  doc: Record<string, unknown>;
}

/** One hour: specs change rarely; `refresh:true` forces a bypass. */
export const DEFAULT_TTL_MS = 60 * 60 * 1000;

function dir(): string {
  return stateDir("swagger");
}

/** Stable per-source cache key (hash so URLs/paths make safe filenames). */
export function keyOf(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

function entryPath(key: string): string {
  return join(dir(), `${key}.json`);
}

function currentPath(): string {
  return join(dir(), "current.json");
}

function writeAtomic(path: string, body: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, body, "utf8");
  renameSync(tmp, path);
}

/** Read a cached entry by key, or undefined if absent/corrupt. */
export function readEntry(key: string): CacheEntry | undefined {
  const path = entryPath(key);
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed === "object" && parsed !== null && "doc" in parsed) {
      return parsed as CacheEntry;
    }
  } catch {
    // A corrupt cache file just means a cache miss — re-fetch, never crash.
  }
  return undefined;
}

/** Persist a cache entry and point `current` at it. */
export function writeEntry(entry: CacheEntry): void {
  const key = keyOf(entry.source);
  writeAtomic(entryPath(key), JSON.stringify(entry));
  writeAtomic(currentPath(), JSON.stringify({ key, source: entry.source }));
}

/** The most-recently-loaded entry, or undefined if nothing loaded yet. */
export function readCurrent(): CacheEntry | undefined {
  const path = currentPath();
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed === "object" && parsed !== null && "key" in parsed) {
      const key = (parsed as { key: unknown }).key;
      if (typeof key === "string") return readEntry(key);
    }
  } catch {
    // Fall through to "nothing loaded".
  }
  return undefined;
}

/** True when a cache entry is still within its TTL. */
export function isFresh(entry: CacheEntry, ttlMs: number, now: number): boolean {
  return now - entry.fetchedAt < ttlMs;
}

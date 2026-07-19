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
import { join } from "node:path";
import { Type } from "typebox";
import type { Static } from "typebox";
import { readJsonState, stateDir, writeJsonState } from "../../core/index.ts";

/** A cached, normalized 3.1 spec plus the metadata needed to refresh it. */
export const CACHE_ENTRY_SCHEMA = Type.Object({
  source: Type.String(),
  etag: Type.Optional(Type.String()),
  fetchedAt: Type.Number(),
  sourceVersion: Type.String(),
  warnings: Type.Array(Type.String()),
  doc: Type.Record(Type.String(), Type.Unknown()),
});
export type CacheEntry = Static<typeof CACHE_ENTRY_SCHEMA>;

const CURRENT_POINTER_SCHEMA = Type.Object({
  key: Type.String(),
  source: Type.Optional(Type.String()),
});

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

/**
 * Read a cached entry by key, or undefined if absent/corrupt. A corrupt cache
 * file is just a miss — re-fetch, never crash — so the read is silent (no notify).
 */
export function readEntry(key: string): CacheEntry | undefined {
  return readJsonState(entryPath(key), CACHE_ENTRY_SCHEMA, undefined);
}

/** Persist a cache entry atomically and point `current` at it. */
export function writeEntry(entry: CacheEntry): void {
  const key = keyOf(entry.source);
  writeJsonState(entryPath(key), entry);
  writeJsonState(currentPath(), { key, source: entry.source });
}

/** The most-recently-loaded entry, or undefined if nothing loaded yet. */
export function readCurrent(): CacheEntry | undefined {
  const pointer = readJsonState(currentPath(), CURRENT_POINTER_SCHEMA, undefined);
  return pointer !== undefined ? readEntry(pointer.key) : undefined;
}

/** True when a cache entry is still within its TTL. */
export function isFresh(entry: CacheEntry, ttlMs: number, now: number): boolean {
  return now - entry.fetchedAt < ttlMs;
}

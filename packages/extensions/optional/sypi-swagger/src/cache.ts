import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { projectStateDir, projectStateKey } from "@synthryn/sypi-coding-agent/extension-api";

export interface CacheEntry {
  readonly source: string;
  readonly authorizationContext: string;
  readonly etag?: string;
  readonly fetchedAt: number;
  readonly sourceVersion: string;
  readonly warnings: readonly string[];
  readonly doc: Record<string, unknown>;
}

export interface SwaggerCacheStorage {
  read(name: string): string | undefined;
  write(name: string, contents: string): void;
}

export interface SwaggerCache {
  readEntry(source: string, authorization: string | undefined): CacheEntry | undefined;
  writeEntry(
    entry: Omit<CacheEntry, "authorizationContext">,
    authorization: string | undefined,
  ): void;
  readCurrent(authorization: string | undefined): CacheEntry | undefined;
}

export const DEFAULT_TTL_MS = 60 * 60 * 1000;

function directory(cwd: string): string {
  const path = projectStateDir("swagger", cwd);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

function filesystemStorage(cwd: string): SwaggerCacheStorage {
  const path = directory(cwd);
  return {
    read: (name) => {
      try {
        return readFileSync(join(path, name), "utf8");
      } catch {
        return undefined;
      }
    },
    write: (name, contents) => {
      const target = join(path, name);
      const temporary = join(path, `.${name}.${process.pid}.tmp`);
      writeFileSync(temporary, contents, { encoding: "utf8", mode: 0o600 });
      renameSync(temporary, target);
    },
  };
}

function scopedStorage(storage: SwaggerCacheStorage, cwd: string): SwaggerCacheStorage {
  const prefix = `${projectStateKey(cwd)}/`;
  return {
    read: (name) => storage.read(`${prefix}${name}`),
    write: (name, contents) => storage.write(`${prefix}${name}`, contents),
  };
}

/** Equivalent local paths and URLs must address the same cache entry. */
export function canonicalSource(source: string): string {
  try {
    return new URL(source).href;
  } catch {
    return resolve(source);
  }
}

/** A non-secret, stable partition key; the authorization value never reaches disk. */
export function authorizationContext(authorization: string | undefined): string {
  if (authorization === undefined) return "anonymous";
  return createHash("sha256").update(authorization).digest("hex");
}

export function keyOf(source: string, authorization: string | undefined): string {
  return createHash("sha256")
    .update(`${canonicalSource(source)}\u0000${authorizationContext(authorization)}`)
    .digest("hex")
    .slice(0, 16);
}

function currentName(authorization: string | undefined): string {
  return `current-${authorizationContext(authorization)}.json`;
}

function decodeEntry(value: unknown): CacheEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entry = value as Record<string, unknown>;
  const fetchedAt = entry["fetchedAt"];
  if (
    typeof entry["source"] !== "string" ||
    typeof entry["authorizationContext"] !== "string" ||
    typeof fetchedAt !== "number" ||
    !Number.isSafeInteger(fetchedAt) ||
    typeof entry["sourceVersion"] !== "string" ||
    !Array.isArray(entry["warnings"]) ||
    typeof entry["doc"] !== "object" ||
    entry["doc"] === null ||
    Array.isArray(entry["doc"])
  )
    return undefined;
  return {
    source: entry["source"],
    authorizationContext: entry["authorizationContext"],
    fetchedAt,
    sourceVersion: entry["sourceVersion"],
    warnings: entry["warnings"].filter((warning): warning is string => typeof warning === "string"),
    doc: entry["doc"] as Record<string, unknown>,
    ...(typeof entry["etag"] === "string" ? { etag: entry["etag"] } : {}),
  };
}

function readJson(storage: SwaggerCacheStorage, name: string): unknown {
  const contents = storage.read(name);
  if (contents === undefined) return undefined;
  try {
    return JSON.parse(contents) as unknown;
  } catch {
    return undefined;
  }
}

/** Build a project- and authorization-partitioned cache. Storage is injected in tests. */
export function createSwaggerCache(cwd: string, storage?: SwaggerCacheStorage): SwaggerCache {
  const activeStorage =
    storage === undefined ? filesystemStorage(cwd) : scopedStorage(storage, cwd);
  const readEntry = (source: string, authorization: string | undefined): CacheEntry | undefined => {
    const canonical = canonicalSource(source);
    const context = authorizationContext(authorization);
    const entry = decodeEntry(readJson(activeStorage, `${keyOf(canonical, authorization)}.json`));
    return entry?.source === canonical && entry.authorizationContext === context
      ? entry
      : undefined;
  };
  return {
    readEntry,
    writeEntry: (entry, authorization) => {
      const source = canonicalSource(entry.source);
      const context = authorizationContext(authorization);
      const stored: CacheEntry = { ...entry, source, authorizationContext: context };
      const key = keyOf(source, authorization);
      activeStorage.write(`${key}.json`, `${JSON.stringify(stored)}\n`);
      activeStorage.write(
        currentName(authorization),
        `${JSON.stringify({ key, context, source })}\n`,
      );
    },
    readCurrent: (authorization) => {
      const pointer = readJson(activeStorage, currentName(authorization));
      if (typeof pointer !== "object" || pointer === null || Array.isArray(pointer))
        return undefined;
      const key = (pointer as Record<string, unknown>)["key"];
      const context = (pointer as Record<string, unknown>)["context"];
      const source = (pointer as Record<string, unknown>)["source"];
      if (
        typeof key !== "string" ||
        typeof source !== "string" ||
        context !== authorizationContext(authorization)
      )
        return undefined;
      const entry = decodeEntry(readJson(activeStorage, `${key}.json`));
      return entry?.authorizationContext === context && entry.source === source ? entry : undefined;
    },
  };
}

export function isFresh(entry: CacheEntry, ttlMs: number, now: number): boolean {
  return now - entry.fetchedAt < ttlMs;
}

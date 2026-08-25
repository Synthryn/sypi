import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { projectStateDir, projectStateKey } from "@synthryn/sypi-coding-agent/extension-api";
export const DEFAULT_TTL_MS = 60 * 60 * 1000;
function directory(cwd) {
  const path = projectStateDir("swagger", cwd);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}
function filesystemStorage(cwd) {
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
function scopedStorage(storage, cwd) {
  const prefix = `${projectStateKey(cwd)}/`;
  return {
    read: (name) => storage.read(`${prefix}${name}`),
    write: (name, contents) => storage.write(`${prefix}${name}`, contents),
  };
}
/** Equivalent local paths and URLs must address the same cache entry. */
export function canonicalSource(source) {
  try {
    return new URL(source).href;
  } catch {
    return resolve(source);
  }
}
/** A non-secret, stable partition key; the authorization value never reaches disk. */
export function authorizationContext(authorization) {
  if (authorization === undefined) return "anonymous";
  return createHash("sha256").update(authorization).digest("hex");
}
export function keyOf(source, authorization) {
  return createHash("sha256")
    .update(`${canonicalSource(source)}\u0000${authorizationContext(authorization)}`)
    .digest("hex")
    .slice(0, 16);
}
function currentName(authorization) {
  return `current-${authorizationContext(authorization)}.json`;
}
function decodeEntry(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entry = value;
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
    warnings: entry["warnings"].filter((warning) => typeof warning === "string"),
    doc: entry["doc"],
    ...(typeof entry["etag"] === "string" ? { etag: entry["etag"] } : {}),
  };
}
function readJson(storage, name) {
  const contents = storage.read(name);
  if (contents === undefined) return undefined;
  try {
    return JSON.parse(contents);
  } catch {
    return undefined;
  }
}
/** Build a project- and authorization-partitioned cache. Storage is injected in tests. */
export function createSwaggerCache(cwd, storage) {
  const activeStorage =
    storage === undefined ? filesystemStorage(cwd) : scopedStorage(storage, cwd);
  const readEntry = (source, authorization) => {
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
      const stored = { ...entry, source, authorizationContext: context };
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
      const key = pointer["key"];
      const context = pointer["context"];
      const source = pointer["source"];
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
export function isFresh(entry, ttlMs, now) {
  return now - entry.fetchedAt < ttlMs;
}

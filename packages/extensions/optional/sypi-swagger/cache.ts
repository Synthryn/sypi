import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";

export interface CacheEntry {
  readonly source: string;
  readonly etag?: string;
  readonly fetchedAt: number;
  readonly sourceVersion: string;
  readonly warnings: readonly string[];
  readonly doc: Record<string, unknown>;
}

export const DEFAULT_TTL_MS = 60 * 60 * 1000;

function directory(): string {
  const path = extensionStateDir("swagger");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

export function keyOf(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, 16);
}

function entryPath(key: string): string {
  return join(directory(), `${key}.json`);
}

function decodeEntry(value: unknown): CacheEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entry = value as Record<string, unknown>;
  if (
    typeof entry["source"] !== "string" ||
    typeof entry["fetchedAt"] !== "number" ||
    typeof entry["sourceVersion"] !== "string" ||
    !Array.isArray(entry["warnings"]) ||
    typeof entry["doc"] !== "object" ||
    entry["doc"] === null ||
    Array.isArray(entry["doc"])
  )
    return undefined;
  return {
    source: entry["source"],
    fetchedAt: entry["fetchedAt"],
    sourceVersion: entry["sourceVersion"],
    warnings: entry["warnings"].filter((warning): warning is string => typeof warning === "string"),
    doc: entry["doc"] as Record<string, unknown>,
    ...(typeof entry["etag"] === "string" ? { etag: entry["etag"] } : {}),
  };
}

export function readEntry(key: string): CacheEntry | undefined {
  try {
    return decodeEntry(JSON.parse(readFileSync(entryPath(key), "utf8")));
  } catch {
    return undefined;
  }
}

export function writeEntry(entry: CacheEntry): void {
  const directoryPath = directory();
  const key = keyOf(entry.source);
  const temporary = join(directoryPath, `.${key}.${process.pid}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, entryPath(key));
  writeFileSync(join(directoryPath, "current.json"), `${JSON.stringify({ key })}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}

export function readCurrent(): CacheEntry | undefined {
  try {
    const pointer: unknown = JSON.parse(readFileSync(join(directory(), "current.json"), "utf8"));
    return typeof pointer === "object" &&
      pointer !== null &&
      typeof (pointer as Record<string, unknown>)["key"] === "string"
      ? readEntry((pointer as Record<string, string>)["key"])
      : undefined;
  } catch {
    return undefined;
  }
}

export function isFresh(entry: CacheEntry, ttlMs: number, now: number): boolean {
  return now - entry.fetchedAt < ttlMs;
}

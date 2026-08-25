import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";

export type JsonObject = Record<string, unknown>;

const LOCK_ATTEMPTS = 10;
const LOCK_RETRY_MS = 10;
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function ensurePrivateParent(path: string): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  chmodSync(parent, 0o700);
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readAtomicStateObject(path: string): JsonObject | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`invalid state file ${path}: ${message}`, { cause: error });
  }
  if (!isJsonObject(parsed)) throw new Error(`invalid state file ${path}: expected an object`);
  return parsed;
}

function writeAtomicStateObject(path: string, value: JsonObject): void {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf-8",
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function acquireStateLock(path: string): () => void {
  let lastError: unknown;
  for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt += 1) {
    try {
      return lockfile.lockSync(path, {
        lockfilePath: `${path}.lock`,
        realpath: false,
      });
    } catch (error) {
      if (errorCode(error) !== "ELOCKED") throw error;
      lastError = error;
      if (attempt < LOCK_ATTEMPTS) Atomics.wait(sleepBuffer, 0, 0, LOCK_RETRY_MS);
    }
  }
  throw lastError;
}

export function updateAtomicStateObject(
  path: string,
  update: (current: JsonObject | undefined) => JsonObject,
): JsonObject {
  ensurePrivateParent(path);
  const release = acquireStateLock(path);
  try {
    const next = update(readAtomicStateObject(path));
    writeAtomicStateObject(path, next);
    return next;
  } finally {
    release();
  }
}

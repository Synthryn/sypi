import { lstatSync, unlinkSync, type Dir } from "node:fs";
import { opendir } from "node:fs/promises";
import { join } from "node:path";
import {
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { removeSpool } from "./output-spool.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";

const MAX_METADATA_BYTES = MAX_CONTROL_FRAME_BYTES;
let defaultRetentionDays = 7;
export const ORIGINAL_DAY_MS = 86_400_000;

interface OriginalLifetime {
  readonly schemaVersion: 1;
  readonly createdAt: number;
  readonly pinned: boolean;
  readonly expired: boolean;
  readonly operation?: ControlValue;
}

export function originalLifetime(path: string): OriginalLifetime {
  const value = readPrivateJson(`${path}.lifetime`, MAX_METADATA_BYTES);
  if (value === undefined) {
    return { schemaVersion: 1, createdAt: lstatSync(path).mtimeMs, pinned: false, expired: false };
  }
  const record = value as OriginalLifetime;
  if (
    !record ||
    record.schemaVersion !== 1 ||
    !Number.isFinite(record.createdAt) ||
    record.createdAt < 0 ||
    typeof record.pinned !== "boolean" ||
    typeof record.expired !== "boolean"
  ) {
    throw new TypeError("invalid original lifetime metadata");
  }
  return record;
}

export function captureOriginalLifetime(path: string, now: number): void {
  if (!Number.isFinite(now) || now < 0) throw new TypeError("invalid original clock");
  writePrivateJsonAtomic(
    `${path}.lifetime`,
    { schemaVersion: 1, createdAt: now, pinned: false, expired: false },
    MAX_METADATA_BYTES,
  );
}

export function pinOriginal(path: string, pinned: boolean): "pinned" | "unpinned" | "expired" {
  return withPrivateFileLock(`${path}.lifetime`, () => {
    const lifetime = originalLifetime(path);
    if (lifetime.expired) return "expired";
    writePrivateJsonAtomic(`${path}.lifetime`, { ...lifetime, pinned }, MAX_METADATA_BYTES);
    return pinned ? "pinned" : "unpinned";
  });
}

export function expireOriginal(
  path: string,
  cutoff: number,
  protectedNow: () => boolean,
  operation?: ControlValue,
): boolean {
  return withPrivateFileLock(`${path}.lifetime`, () => {
    const lifetime = originalLifetime(path);
    if (lifetime.pinned || lifetime.createdAt > cutoff || protectedNow()) return false;
    // Publish the tombstone before unlink: interrupted collection never looks like an empty result.
    writePrivateJsonAtomic(
      `${path}.lifetime`,
      { ...lifetime, expired: true, operation },
      MAX_METADATA_BYTES,
    );
    unlinkSync(path);
    removeSpool(path);
    return true;
  });
}

/** A retained directory cursor bounds both enumeration and payload reads per maintenance tick. */
export function originalCandidates(directory: string) {
  let cursor: Dir | undefined;
  return {
    async next(): Promise<string | undefined> {
      if (!cursor) {
        try {
          cursor = await opendir(directory);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw error;
        }
      }
      const entry = await cursor.read();
      if (!entry) {
        await cursor.close();
        cursor = undefined;
        return undefined;
      }
      return entry.isFile() && /^original-[a-f0-9]{64}\.json$/u.test(entry.name)
        ? join(directory, entry.name)
        : "";
    },
    async close(): Promise<void> {
      await cursor?.close();
      cursor = undefined;
    },
  };
}

export function retentionDays(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 36500)
    throw new TypeError("retentionDays must be an integer between 1 and 36500");
  return value as number;
}

/** The retention a profile starts with until a client saves its own; set once at start. */
export function setDefaultRetentionDays(days: number): void {
  defaultRetentionDays = retentionDays(days);
}

export function originalRetentionSettings(path: string): {
  readonly revision: number;
  readonly retentionDays: number;
} {
  const value = readPrivateJson(path, MAX_METADATA_BYTES) as Record<string, unknown> | undefined;
  if (value === undefined) return { revision: 0, retentionDays: defaultRetentionDays };
  if (
    value["schemaVersion"] !== 1 ||
    !Number.isSafeInteger(value["revision"]) ||
    (value["revision"] as number) < 0
  )
    throw new TypeError("invalid original retention settings");
  return {
    revision: value["revision"] as number,
    retentionDays: retentionDays(value["retentionDays"]),
  };
}

export function setOriginalRetentionSettings(path: string, expectedRevision: number, days: number) {
  retentionDays(days);
  return withPrivateFileLock(path, () => {
    const current = originalRetentionSettings(path);
    if (current.revision !== expectedRevision) return { status: "conflict" as const, ...current };
    if (current.revision === Number.MAX_SAFE_INTEGER)
      throw new RangeError("retention settings revision exhausted");
    const next = { revision: current.revision + 1, retentionDays: days };
    writePrivateJsonAtomic(path, { schemaVersion: 1, ...next }, MAX_METADATA_BYTES);
    return { status: "updated" as const, ...next };
  });
}

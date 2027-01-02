import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The longest a call waits for the others: each of them needs a few milliseconds. */
const WAIT_MS = 1000;

/**
 * Runs `work` while no other process or plugin thread does so for the same file; throws when its turn
 * does not come in time. The lock is SQLite's on an empty file beside it: the system drops it with
 * the process that held it, so a killed one blocks nobody and no stale lock has to be taken over.
 */
export function locked<T>(file: string, work: () => T): T {
  mkdirSync(dirname(file), { recursive: true });
  const lock = new DatabaseSync(`${file}.lock`, { timeout: WAIT_MS });
  try {
    lock.exec("BEGIN IMMEDIATE");
    return work();
  } finally {
    lock.close();
  }
}

/** Changes whenever the file is replaced; empty when there is none. */
export function versionOf(file: string): string {
  const found = statSync(file, { bigint: true, throwIfNoEntry: false });
  return found ? `${found.ino} ${found.mtimeNs} ${found.size}` : "";
}

/** Replaces the file in one step, so a reader sees the old one or the new one. */
export function replace(file: string, text: string): void {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

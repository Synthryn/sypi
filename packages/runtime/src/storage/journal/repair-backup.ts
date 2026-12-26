import { closeSync, existsSync, openSync, renameSync, rmSync } from "node:fs";
import { isDamaged } from "./salvage.ts";
import type { Database } from "./types.ts";

/** The journal as it was before SyPi first closed interrupted turns in it. */
export const repairBackupPath = (databasePath: string): string =>
  `${databasePath}.before-turn-repair`;

/**
 * Copies the journal once, before the first open that rewrites its turns. Returns `false` when no copy
 * could be made (a full disk): the turns then stay as they are and the next open tries again.
 */
export function backUpBeforeRepair(database: Database, databasePath: string): boolean {
  const target = repairBackupPath(databasePath);
  if (existsSync(target)) return true;
  const partial = `${target}.${process.pid}.partial`;
  try {
    rmSync(partial, { force: true });
    // SQLite accepts an existing empty file, which keeps the copy private from its first byte.
    closeSync(openSync(partial, "wx", 0o600));
    database.prepare("VACUUM INTO ?").run(partial);
    renameSync(partial, target);
    return true;
  } catch (error) {
    try {
      rmSync(partial, { force: true });
    } catch {
      // A leftover copy must not keep the journal from opening.
    }
    // Bad bytes never copy, however often it is tried: the journal needs recovery instead.
    if (isDamaged(error)) throw error;
    return false;
  }
}

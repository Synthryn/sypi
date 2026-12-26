import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { addStartupNotice } from "../startup-notices.ts";
import { repairBackupPath } from "./repair-backup.ts";
import { isDamaged, refuseNewerFormat, salvage } from "./salvage.ts";
import type { Database } from "./types.ts";

type Open = (path: string) => Promise<{ readonly database: Database }>;

const NOTHING = "Nothing could be read from it. A new, empty journal is at";

/**
 * Replaces a damaged journal with a new one holding what could be read. The damaged file stays in
 * place until the new one is complete and has opened once, so a failure or a kill before then
 * changes nothing and the next start tries again.
 */
export async function recoverJournal(file: string, open: Open): Promise<void> {
  const building = `${file}.recovering`;
  const discard = () => {
    for (const path of [building, `${building}-wal`, `${building}-shm`, repairBackupPath(building)])
      rmSync(path, { force: true });
  };
  discard();
  let saved: string;
  try {
    try {
      saved = await fill(file, building, open);
    } catch (error) {
      if (!isUnusable(error)) throw error;
      discard();
      (await open(building)).database.close();
      saved = NOTHING;
    }
  } catch (error) {
    discard();
    throw error;
  }
  rmSync(repairBackupPath(building), { force: true });
  let aside = `${file}.bad-${Date.now()}`;
  for (let n = 1; existsSync(aside); n++) aside = `${file}.bad-${Date.now()}-${n}`;
  // From this rename on the new journal is known to be complete; `finishRecovery` can do the rest.
  renameSync(building, `${aside}.new`);
  swap(file, aside, saved);
}

/** Completes a replacement that was stopped halfway. */
export function finishRecovery(file: string): void {
  if (!existsSync(dirname(file))) return;
  const ready = readdirSync(dirname(file)).find(
    (name) => name.startsWith(`${basename(file)}.bad-`) && name.endsWith(".new"),
  );
  if (ready !== undefined)
    swap(file, join(dirname(file), ready.slice(0, -".new".length)), "What could be read is in");
}

/** Bad bytes, or salvaged rows our own checks refuse. Failed reads, writes and locks are neither. */
function isUnusable(error: unknown): boolean {
  return isDamaged(error) || (error instanceof Error && !("code" in error));
}

async function fill(file: string, building: string, open: Open): Promise<string> {
  const { DatabaseSync } = await import("node:sqlite");
  const source = new DatabaseSync(file, { readOnly: true, defensive: false });
  let result: ReturnType<typeof salvage>;
  try {
    // Lets SQLite read a file shorter than its header says, which is what truncation leaves.
    source.exec("PRAGMA writable_schema = ON");
    refuseNewerFormat(source);
    const { database } = await open(building);
    try {
      result = salvage(source, database);
    } finally {
      database.close();
    }
  } finally {
    source.close();
  }
  (await open(building)).database.close();
  if (!result.kept) return NOTHING;
  return result.lost ? "Some of it was lost; the rest is in" : "What could be read was saved to";
}

/** Each step can be repeated, so a crash between any two is finished by the next start. */
function swap(file: string, aside: string, saved: string): void {
  if (existsSync(file)) {
    // The WAL goes first: it must never be left beside the new journal.
    if (existsSync(`${file}-wal`)) renameSync(`${file}-wal`, `${aside}-wal`);
    rmSync(`${file}-shm`, { force: true });
    renameSync(file, aside);
  }
  // Before the last step: a crash here repeats the notice instead of losing it.
  addStartupNotice(
    dirname(file),
    `The session journal was damaged. It was set aside as ${aside}. ${saved} ${file}.`,
  );
  renameSync(`${aside}.new`, file);
}

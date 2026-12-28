import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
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
    await settle(building);
  } catch (error) {
    discard();
    throw error;
  }
  rmSync(repairBackupPath(building), { force: true });
  const aside = unused(`${file}.bad-${Date.now()}`);
  // From this rename on the new journal is known to be complete; `finishRecovery` can do the rest.
  renameSync(building, `${aside}.new`);
  swap(file, aside, saved);
}

/**
 * Moves everything from the new journal's WAL into its main file, the only one that is renamed into
 * place. Closing tries the same but says nothing when the disk is full.
 */
async function settle(building: string): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(building, { timeout: 1000 });
  try {
    const row = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (row?.["busy"] !== 0)
      throw Object.assign(new Error("the recovered session journal could not be completed"), {
        code: "ERR_JOURNAL_BUSY",
      });
  } finally {
    database.close();
  }
}

function unused(path: string): string {
  let free = path;
  for (let n = 1; existsSync(free); n++) free = `${path}-${n}`;
  return free;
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
  let meanwhile = "";
  if (existsSync(file)) {
    // The damaged journal is aside already when another SyPi made a new one after a crash here.
    const kept = unused(aside);
    if (kept !== aside) meanwhile = ` A journal made since then was set aside as ${kept}.`;
    // The WAL goes first: it must never be left beside the new journal.
    if (existsSync(`${file}-wal`)) renameSync(`${file}-wal`, `${kept}-wal`);
    rmSync(`${file}-shm`, { force: true });
    renameSync(file, kept);
  }
  // Before the last step: a crash here repeats the notice instead of losing it.
  addStartupNotice(
    dirname(file),
    `The session journal was damaged. It was set aside as ${aside}. ${saved} ${file}.${meanwhile}`,
  );
  renameSync(`${aside}.new`, file);
}

/** The set-aside copies of `file` (and their logs) whose bytes mention `sessionId`. */
export function setAsideHolding(file: string, sessionId: string): string[] {
  const prefix = `${basename(file)}.bad-`;
  return readdirSync(dirname(file))
    .filter((name) => name.startsWith(prefix))
    .map((name) => join(dirname(file), name))
    .filter((path) => {
      try {
        return readFileSync(path).includes(sessionId);
      } catch {
        // Unreadable: it cannot be ruled out.
        return true;
      }
    });
}

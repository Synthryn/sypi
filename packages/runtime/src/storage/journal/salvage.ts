import { existsSync, renameSync, rmSync } from "node:fs";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { PURGED_EVENTS_KEY } from "./purge-markers.ts";

/** SQLITE_CORRUPT or SQLITE_NOTADB: the bytes are bad. Busy, full and I/O errors are not. */
export function isDamaged(error: unknown): boolean {
  const code: unknown = error instanceof Error ? Reflect.get(error, "errcode") : undefined;
  return typeof code === "number" && ((code & 0xff) === 11 || (code & 0xff) === 26);
}

/** The new journal could not be written: a full disk, a lock or a read-only file, not bad bytes. */
export function isUnwritable(error: unknown): boolean {
  const code: unknown = error instanceof Error ? Reflect.get(error, "errcode") : undefined;
  return typeof code === "number" && [5, 6, 8, 13, 14].includes(code & 0xff);
}

/** Undoes `setJournalAside`, so the next start can try again. */
export function restoreJournal(file: string, aside: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  // A crash in between leaves the WAL without a journal beside it, never the other way round.
  if (existsSync(`${aside}-wal`)) renameSync(`${aside}-wal`, `${file}-wal`);
  renameSync(aside, file);
  // Reading the set-aside journal made this one; SQLite rebuilds it.
  rmSync(`${aside}-shm`, { force: true });
}

/** Moves a journal and its WAL to matching `.bad-<time>` names, so SQLite still reads them together. */
export function setJournalAside(file: string): string {
  let aside = `${file}.bad-${Date.now()}`;
  for (let n = 1; existsSync(aside); n++) aside = `${file}.bad-${Date.now()}-${n}`;
  // The WAL goes first: a crash in between must not leave it beside a new, empty journal.
  if (existsSync(`${file}-wal`)) renameSync(`${file}-wal`, `${aside}-wal`);
  rmSync(`${file}-shm`, { force: true });
  renameSync(file, aside);
  return aside;
}

/**
 * Copies every row that can still be read from `source` into the fresh journal `target`, reading each
 * table from both ends so one bad page does not lose what lies past it. Rows left without the row
 * they belong to are dropped. Returns whether anything could not be read.
 */
export function salvage(source: DatabaseSync, target: DatabaseSync): boolean {
  let lost = false;
  const tables = target
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { readonly name: string }[];
  target.exec("PRAGMA foreign_keys = OFF");
  target.exec("BEGIN");
  for (const { name } of tables) {
    const columns = new Set(
      (target.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name),
    );
    // A fresh journal already holds these tables' defaults, which the old rows replace.
    let replace = name === "conversation_meta_v1" || name === "authority_meta_v4";
    for (const direction of ["ASC", "DESC"]) {
      try {
        const rows = source
          .prepare(`SELECT * FROM ${name} NOT INDEXED ORDER BY rowid ${direction}`)
          .iterate() as Iterable<Record<string, SQLInputValue>>;
        for (const row of rows) {
          if (
            name === "journal_meta" &&
            (row["key"] === "format" || row["key"] === PURGED_EVENTS_KEY)
          )
            continue;
          if (replace) target.exec(`DELETE FROM ${name}`);
          replace = false;
          const keys = Object.keys(row).filter((key) => columns.has(key));
          try {
            target
              .prepare(
                `INSERT OR ${name === "journal_meta" ? "REPLACE" : "IGNORE"} INTO ${name} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
              )
              .run(...keys.map((key) => row[key] ?? null));
          } catch (error) {
            if (isUnwritable(error)) throw error;
            lost = true;
          }
        }
        break;
      } catch (error) {
        if (isUnwritable(error)) throw error;
        // A table an older journal never had is not a loss.
        if (!/no such table/u.test(String(error))) lost = true;
      }
    }
  }
  for (;;) {
    const orphans = target.prepare("PRAGMA foreign_key_check").all() as {
      table: string;
      rowid: number;
    }[];
    if (orphans.length === 0) break;
    lost = true;
    for (const { table, rowid } of orphans)
      target.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(rowid);
  }
  // Past every sequence that survived, so a new event never reuses one; the purge marker allows the gap.
  const newest = target
    .prepare(
      `SELECT sequence FROM (SELECT sequence FROM journal_events UNION ALL SELECT sequence FROM conversation_records_v1
       UNION ALL SELECT value FROM journal_meta WHERE key = 'last_sequence') ORDER BY length(sequence) DESC, sequence DESC LIMIT 1`,
    )
    .get() as { readonly sequence: string };
  const set = target.prepare("INSERT OR REPLACE INTO journal_meta(key, value) VALUES (?, ?)");
  set.run("last_sequence", newest.sequence);
  set.run(PURGED_EVENTS_KEY, newest.sequence);
  target.exec("COMMIT");
  target.exec("PRAGMA foreign_keys = ON");
  return lost;
}

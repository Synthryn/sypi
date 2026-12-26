import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { PURGED_EVENTS_KEY } from "./purge-markers.ts";
import { JOURNAL_SCHEMA_VERSION } from "./schema.ts";

const CORE_TABLES: ReadonlySet<string> = new Set([
  "journal_effects",
  "journal_events",
  "journal_meta",
  "journal_submissions",
]);

/** SQLITE_CORRUPT or SQLITE_NOTADB: the bytes are bad. Busy, full and I/O errors are not. */
export function isDamaged(error: unknown): boolean {
  const code: unknown = error instanceof Error ? Reflect.get(error, "errcode") : undefined;
  return typeof code === "number" && ((code & 0xff) === 11 || (code & 0xff) === 26);
}

/** The disk, a lock, memory or permissions failed, so nothing is known about the rows. */
function isUnavailable(error: unknown): boolean {
  const code: unknown = error instanceof Error ? Reflect.get(error, "errcode") : undefined;
  return typeof code === "number" && [3, 5, 6, 7, 8, 10, 13, 14].includes(code & 0xff);
}

function formatOf(database: DatabaseSync): string | undefined {
  try {
    const row = database.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get();
    return typeof row?.["value"] === "string" ? row["value"] : undefined;
  } catch (error) {
    if (isUnavailable(error)) throw error;
    return undefined;
  }
}

/** A newer SyPi's journal is refused, damaged or not: this one would drop what it does not know. */
export function refuseNewerFormat(source: DatabaseSync): void {
  const format = formatOf(source);
  const version = Number(/^journal-candidate-v(\d+)/u.exec(format ?? "")?.[1] ?? 0);
  if (version > JOURNAL_SCHEMA_VERSION)
    throw Object.assign(
      new Error(
        `the session journal is damaged and was written by a newer SyPi (${format}); it was left as it is. Start the newer version to recover it`,
      ),
      { code: "ERR_JOURNAL_NEWER" },
    );
}

/**
 * Copies every row that can still be read from `source` into the fresh journal `target`, reading each
 * table from both ends so one bad page does not lose what lies past it. Rows left without the row
 * they belong to are dropped. Returns whether anything was lost and whether any turn was kept.
 */
export function salvage(
  source: DatabaseSync,
  target: DatabaseSync,
): { readonly lost: boolean; readonly kept: boolean } {
  let lost = false;
  const format = formatOf(source);
  const older = format !== undefined && format !== formatOf(target);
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
            if (isUnavailable(error)) throw error;
            lost = true;
          }
        }
        break;
      } catch (error) {
        if (isUnavailable(error)) throw error;
        // Only an older journal may lack a table, and never one of the first ones.
        if (!older || CORE_TABLES.has(name) || !/no such table/u.test(String(error))) lost = true;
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
  const kept = target.prepare("SELECT 1 FROM journal_submissions LIMIT 1").get() !== undefined;
  return { lost, kept };
}

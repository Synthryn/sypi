import { DatabaseSync } from "node:sqlite";

const BASE_TABLES = new Set([
  "journal_effects",
  "journal_events",
  "journal_meta",
  "journal_submissions",
]);

/**
 * Reduce a closed journal to the first supported format: only the four base tables, with
 * the v1 format marker. Opening it afterwards exercises the explicit upgrade path. Only
 * journals whose events are all base journal events (admissions and effects) qualify.
 */
export function reduceToLegacyJournalV1(path: string): void {
  const database = new DatabaseSync(path);
  try {
    const objects = database
      .prepare(
        "SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'index', 'view', 'trigger')",
      )
      .all() as { type: string; name: string }[];
    database.exec("PRAGMA foreign_keys = OFF");
    for (const { type, name } of objects.filter((object) => object.type !== "table"))
      if (!BASE_TABLES.has(name)) database.exec(`DROP ${type.toUpperCase()} IF EXISTS "${name}"`);
    for (const { name } of objects.filter((object) => object.type === "table"))
      if (!BASE_TABLES.has(name)) database.exec(`DROP TABLE "${name}"`);
    database.prepare("DELETE FROM journal_meta WHERE key NOT IN ('format', 'last_sequence')").run();
    database
      .prepare("UPDATE journal_meta SET value = 'journal-candidate-v1' WHERE key = 'format'")
      .run();
  } finally {
    database.close();
  }
}

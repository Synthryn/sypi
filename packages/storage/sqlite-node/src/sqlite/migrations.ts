import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { SqliteDatabase } from "./types.ts";

export interface SqliteMigration {
  id: string;
  sql: string;
}

async function readEmbeddedFile(fileName: string): Promise<string | undefined> {
  const bun = (globalThis as { Bun?: { embeddedFiles?: unknown } }).Bun;
  const files = bun?.embeddedFiles;
  if (!Array.isArray(files)) return undefined;
  const dot = fileName.lastIndexOf(".");
  const stem = dot === -1 ? fileName : fileName.slice(0, dot);
  const suffix = dot === -1 ? "" : fileName.slice(dot);
  const blobs = files as { name?: unknown; text?: () => Promise<string> }[];
  const match = blobs.find(
    (file) =>
      typeof file.name === "string" &&
      (file.name === fileName || (file.name.startsWith(`${stem}-`) && file.name.endsWith(suffix))),
  );
  return match && typeof match.text === "function" ? await match.text() : undefined;
}

async function loadMigrationSql(relativePath: string): Promise<string> {
  try {
    return await readFile(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
  } catch (error) {
    // A compiled Bun binary carries no migrations directory on disk; the build
    // passes each .sql file as a compile input instead, and Bun lists it on
    // `Bun.embeddedFiles` under its basename plus a content hash.
    const embedded = await readEmbeddedFile(relativePath.split("/").pop() ?? relativePath);
    if (embedded !== undefined) return embedded;
    throw error;
  }
}

/** Applied in the order returned; nothing else orders them. */
export async function loadMigrations(): Promise<SqliteMigration[]> {
  return [
    {
      id: "001_initial.sql",
      sql: await loadMigrationSql("./migrations/001_initial.sql"),
    },
  ];
}

async function ensureMigrationsTable(db: SqliteDatabase): Promise<void> {
  await db.exec(`
CREATE TABLE IF NOT EXISTS migrations (
	id TEXT PRIMARY KEY,
	applied_at TEXT NOT NULL
);
`);
}

export async function applyMigrations(db: SqliteDatabase): Promise<void> {
  await ensureMigrationsTable(db);
  const migrations = await loadMigrations();
  const appliedRows = await db
    .prepare("SELECT id FROM migrations ORDER BY applied_at, id")
    .all<{ id: string }>();
  const applied = new Set(appliedRows.map((row) => row.id));

  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    await db.transaction(async () => {
      await db.exec(migration.sql);
      // OR IGNORE: two cold starts can both find this migration unapplied and race to
      // record it. The migration body above is itself idempotent (CREATE TABLE/INDEX IF
      // NOT EXISTS), so the loser recording a no-op here is correct, not a lost write.
      await db
        .prepare("INSERT OR IGNORE INTO migrations (id, applied_at) VALUES (?, ?)")
        .run(migration.id, new Date().toISOString());
    });
    applied.add(migration.id);
  }
}

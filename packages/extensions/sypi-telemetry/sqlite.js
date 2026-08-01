/** Package-owned SQLite adapter. Missing runtime support disables recording. */

/**
 * @typedef {{ run(...params: (string | number | null)[]): unknown }} SqliteStatement
 * @typedef {{ prepare(sql: string): SqliteStatement, exec(sql: string): void, close(): void }} SqliteDatabase
 */

let attempted = false;
let DatabaseSync;

/** Resolve Node's built-in adapter without making extension loading fail on other runtimes. */
async function databaseConstructor() {
  if (attempted) return DatabaseSync;
  attempted = true;
  try {
    const module = await import(["node", "sqlite"].join(":"));
    if (typeof module.DatabaseSync === "function") DatabaseSync = module.DatabaseSync;
  } catch {
    DatabaseSync = undefined;
  }
  return DatabaseSync;
}

/** Open SQLite owned by this package, or undefined when runtime does not provide it. */
export async function openSqlite(path) {
  const Database = await databaseConstructor();
  if (Database === undefined) return undefined;
  return new Database(path);
}

/** Reset dynamic-runtime decision for isolated tests. */
export function resetSqliteAdapter() {
  attempted = false;
  DatabaseSync = undefined;
}

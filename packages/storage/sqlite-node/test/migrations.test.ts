import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations, createNodeSqliteFactory, type SqliteDatabase } from "../src/index.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-sqlite-migrations-test-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const APPLIED_MIGRATIONS_SQL = "SELECT id FROM migrations ORDER BY applied_at, id";

/** Delays the return of the "which migrations are already applied" read until
 *  `awaitBeforeReturning` settles, without delaying the read itself - the
 *  underlying SELECT still runs (and returns) against whatever state existed
 *  the moment this is called, exactly like a second cold start that checked
 *  before a racing first cold start had recorded its migration. */
function withDelayedAppliedCheck(
  db: SqliteDatabase,
  awaitBeforeReturning: Promise<void>,
): SqliteDatabase {
  return {
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
    transaction: (fn) => db.transaction(fn),
    prepare(sql: string) {
      const statement = db.prepare(sql);
      if (sql !== APPLIED_MIGRATIONS_SQL) return statement;
      return {
        run: (...params: unknown[]) => statement.run(...params),
        get: <TRow extends object>(...params: unknown[]) => statement.get<TRow>(...params),
        async all<TRow extends object>(...params: unknown[]): Promise<TRow[]> {
          const rows = await statement.all<TRow>(...params);
          await awaitBeforeReturning;
          return rows;
        },
      };
    },
  };
}

describe("applyMigrations: concurrent cold starts", () => {
  // Regression test for finding #5: two connections opening a brand-new
  // database both find the migrations table empty and both decide
  // "001_initial.sql" is unapplied. Whichever commits second must not fail -
  // INSERT OR IGNORE (migrations.ts) makes recording an already-applied
  // migration a no-op instead of a primary-key conflict that fails the
  // second connection's entire open().
  it("the second connection's redundant migration record does not fail", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const dbA = await createNodeSqliteFactory().open(databasePath);
    const dbB = await createNodeSqliteFactory().open(databasePath);

    const releaseA = createDeferred<void>();
    const gatedA = withDelayedAppliedCheck(dbA, releaseA.promise);

    const pendingA = applyMigrations(gatedA);
    await applyMigrations(dbB);
    releaseA.resolve();

    await expect(pendingA).resolves.toBeUndefined();

    const migrations = await dbA.prepare("SELECT id FROM migrations").all<{ id: string }>();
    expect(migrations).toEqual([{ id: "001_initial.sql" }]);

    await dbA.close();
    await dbB.close();
  });
});

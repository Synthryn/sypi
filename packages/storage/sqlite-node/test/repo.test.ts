import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SessionError,
  type SessionStorage,
  type SessionTreeEntry,
} from "@synthryn/sypi-agent-core";
import { NodeExecutionEnv } from "@synthryn/sypi-agent-core/node";
import { afterEach, describe, expect, it } from "vitest";
import {
  createNodeSqliteFactory,
  type SqliteDatabase,
  type SqliteDatabaseFactory,
  SqliteIntegerRangeError,
  SqliteOperationCleanupError,
  SqliteSessionRepo,
  type SqliteSessionMetadata,
} from "../src/index.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-sqlite-node-test-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

function createEntry(): SessionTreeEntry {
  return {
    type: "custom",
    id: "entry-1",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    customType: "test-entry",
    data: { stable: true },
  };
}

async function cleanupStorage(storage: SessionStorage): Promise<void> {
  const cleanup = (storage as SessionStorage & { cleanup?: () => Promise<void> }).cleanup;
  if (cleanup !== undefined) await cleanup.call(storage);
}

class LockedDatabase implements SqliteDatabase {
  closed = false;

  async exec(): Promise<void> {
    throw new Error("database is locked");
  }

  prepare(): never {
    throw new Error("prepare must not run after locked open");
  }

  async transaction<T>(): Promise<T> {
    throw new Error("transaction must not run after locked open");
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

describe("sqlite session repository", () => {
  it("round-trips entries and records one migration", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const env = new NodeExecutionEnv({ cwd: root });
    const sqlite = createNodeSqliteFactory();
    const repo = new SqliteSessionRepo({ env, sqlite, databasePath });
    const session = await repo.create({
      cwd: root,
      id: "session-1",
      metadata: { profile: "test" },
    });
    await session.getStorage().appendEntry(createEntry());
    const metadata = await session.getMetadata();
    await cleanupStorage(session.getStorage());

    const reopened = await repo.open(metadata);
    expect(await reopened.getEntries()).toEqual([createEntry()]);
    expect(
      (await repo.list({ cwd: root })).map(({ id, metadata: value }) => ({ id, metadata: value })),
    ).toEqual([{ id: "session-1", metadata: { profile: "test" } }]);
    await cleanupStorage(reopened.getStorage());

    const db = await sqlite.open(databasePath);
    try {
      const migrations = await db
        .prepare("SELECT id FROM migrations ORDER BY id")
        .all<{ id: string }>();
      expect(migrations).toEqual([{ id: "001_initial.sql" }]);
    } finally {
      await db.close();
    }
  });

  it("rejects an unsafe node:sqlite row id instead of rounding it", async () => {
    const root = createTempDir();
    const sqlite = createNodeSqliteFactory();
    const db = await sqlite.open(join(root, "precision.sqlite"));
    try {
      await db.exec("CREATE TABLE precision_test (id INTEGER PRIMARY KEY)");
      await expect(
        db.prepare("INSERT INTO precision_test (id) VALUES (?)").run(9_007_199_254_740_992n),
      ).rejects.toThrow(SqliteIntegerRangeError);
    } finally {
      await db.close();
    }
  });

  it("rejects a corrupt database", async () => {
    const root = createTempDir();
    const databasePath = join(root, "corrupt.sqlite");
    writeFileSync(databasePath, "not a sqlite database");
    const repo = new SqliteSessionRepo({
      env: new NodeExecutionEnv({ cwd: root }),
      sqlite: createNodeSqliteFactory(),
      databasePath,
    });
    const metadata: SqliteSessionMetadata = {
      id: "corrupt",
      createdAt: "2026-01-01T00:00:00.000Z",
      cwd: root,
      path: databasePath,
    };

    await expect(repo.open(metadata)).rejects.toThrow(/not a database|malformed/iu);
  });

  it("fails a corrupt entry read with the affected session and entry ids", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const env = new NodeExecutionEnv({ cwd: root });
    const sqlite = createNodeSqliteFactory();
    const repo = new SqliteSessionRepo({ env, sqlite, databasePath });
    const session = await repo.create({ cwd: root, id: "corrupt-entry-session" });
    await session.getStorage().appendEntry(createEntry());
    const metadata = await session.getMetadata();
    await cleanupStorage(session.getStorage());

    const db = await sqlite.open(databasePath);
    try {
      await db
        .prepare("UPDATE session_entries SET payload = ? WHERE session_id = ? AND id = ?")
        .run("{not valid json", metadata.id, "entry-1");
    } finally {
      await db.close();
    }

    const reopened = await repo.open(metadata);
    let caught: unknown;
    try {
      await reopened.getStorage().getEntries();
    } catch (error) {
      caught = error;
    } finally {
      await cleanupStorage(reopened.getStorage());
    }
    expect(caught).toBeInstanceOf(SessionError);
    if (!(caught instanceof SessionError)) throw new Error("expected typed session corruption");
    expect(caught.code).toBe("invalid_entry");
    expect(caught.message).toContain("corrupt-entry-session");
    expect(caught.message).toContain("entry-1");
  });

  it("propagates a locked-open error and closes the database", async () => {
    const root = createTempDir();
    const database = new LockedDatabase();
    const sqlite: SqliteDatabaseFactory = { open: async () => database };
    const repo = new SqliteSessionRepo({
      env: new NodeExecutionEnv({ cwd: root }),
      sqlite,
      databasePath: join(root, "locked.sqlite"),
    });

    await expect(repo.create({ cwd: root, id: "locked" })).rejects.toThrow("database is locked");
    expect(database.closed).toBe(true);
  });

  it("delete() on a database that was never created does not create one", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const repo = new SqliteSessionRepo({
      env: new NodeExecutionEnv({ cwd: root }),
      sqlite: createNodeSqliteFactory(),
      databasePath,
    });
    const metadata: SqliteSessionMetadata = {
      id: "never-created",
      createdAt: "2026-01-01T00:00:00.000Z",
      cwd: root,
      path: databasePath,
    };

    await expect(repo.delete(metadata)).rejects.toThrow(/not found/iu);
    expect(existsSync(databasePath)).toBe(false);
  });

  it("list() skips a session with corrupt metadata JSON and still returns the rest", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const env = new NodeExecutionEnv({ cwd: root });
    const sqlite = createNodeSqliteFactory();
    const repo = new SqliteSessionRepo({ env, sqlite, databasePath });
    await repo.create({ cwd: root, id: "good-session", metadata: { ok: true } });

    const db = await sqlite.open(databasePath);
    try {
      await db
        .prepare(
          "INSERT INTO sessions (id, created_at, metadata, cwd, parent_session_id, active_leaf_id) VALUES (?, ?, ?, ?, NULL, NULL)",
        )
        .run("corrupt-session", "2026-01-02T00:00:00.000Z", "{not valid json", root);
    } finally {
      await db.close();
    }

    const sessions = await repo.list({ cwd: root });
    expect(sessions.map((session) => session.id)).toEqual(["good-session"]);
  });

  it("fork() rolls back a mid-loop failure so retrying with the same id succeeds", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const env = new NodeExecutionEnv({ cwd: root });
    const realSqlite = createNodeSqliteFactory();

    const sourceRepo = new SqliteSessionRepo({ env, sqlite: realSqlite, databasePath });
    const source = await sourceRepo.create({ cwd: root, id: "source-session" });
    const sourceStorage = source.getStorage();
    await sourceStorage.appendEntry({
      type: "custom",
      id: "e1",
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      customType: "test-entry",
      data: {},
    });
    await sourceStorage.appendEntry({
      type: "custom",
      id: "e2",
      parentId: "e1",
      timestamp: "2026-01-01T00:00:01.000Z",
      customType: "test-entry",
      data: {},
    });
    await sourceStorage.appendEntry({
      type: "custom",
      id: "e3",
      parentId: "e2",
      timestamp: "2026-01-01T00:00:02.000Z",
      customType: "test-entry",
      data: {},
    });
    const sourceMetadata = await source.getMetadata();
    await cleanupStorage(sourceStorage);

    // Fails the second forked entry's insert, leaving the new session row plus
    // exactly one committed entry - the "half-forked" state fork() must clean up.
    let insertCount = 0;
    const failingSqlite: SqliteDatabaseFactory = {
      async open(path: string): Promise<SqliteDatabase> {
        const real = await realSqlite.open(path);
        return {
          exec: (sql) => real.exec(sql),
          close: () => real.close(),
          transaction: (fn) => real.transaction(fn),
          prepare(sql: string) {
            const statement = real.prepare(sql);
            if (!sql.startsWith("INSERT INTO session_entries")) return statement;
            return {
              get: (...params: unknown[]) => statement.get(...params),
              all: (...params: unknown[]) => statement.all(...params),
              async run(...params: unknown[]) {
                insertCount += 1;
                if (insertCount === 2) throw new Error("simulated mid-fork failure");
                return statement.run(...params);
              },
            };
          },
        };
      },
    };

    const forkingRepo = new SqliteSessionRepo({ env, sqlite: failingSqlite, databasePath });
    await expect(
      forkingRepo.fork(sourceMetadata, { cwd: root, id: "forked-session" }),
    ).rejects.toThrow(/Failed to append SQLite session entry e2/u);

    const verifyRepo = new SqliteSessionRepo({ env, sqlite: realSqlite, databasePath });
    const sessionsAfterFailure = await verifyRepo.list({ cwd: root });
    expect(sessionsAfterFailure.map((session) => session.id)).not.toContain("forked-session");

    const retried = await verifyRepo.fork(sourceMetadata, { cwd: root, id: "forked-session" });
    expect((await retried.getStorage().getEntries()).map((entry) => entry.id)).toEqual([
      "e1",
      "e2",
      "e3",
    ]);
    await cleanupStorage(retried.getStorage());
  });

  it("fork() retains both the append failure and rollback failure", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const env = new NodeExecutionEnv({ cwd: root });
    const realSqlite = createNodeSqliteFactory();
    const sourceRepo = new SqliteSessionRepo({ env, sqlite: realSqlite, databasePath });
    const source = await sourceRepo.create({ cwd: root, id: "cleanup-source" });
    await source.getStorage().appendEntry(createEntry());
    const sourceMetadata = await source.getMetadata();
    await cleanupStorage(source.getStorage());

    const insertFailure = new Error("simulated fork insert failure");
    const rollbackFailure = new Error("simulated fork rollback failure");
    let forkInsertFailed = false;
    const failingSqlite: SqliteDatabaseFactory = {
      async open(path: string): Promise<SqliteDatabase> {
        const real = await realSqlite.open(path);
        return {
          exec: (sql) => real.exec(sql),
          close: () => real.close(),
          transaction: (fn) =>
            forkInsertFailed ? Promise.reject(rollbackFailure) : real.transaction(fn),
          prepare(sql: string) {
            const statement = real.prepare(sql);
            if (!sql.startsWith("INSERT INTO session_entries")) return statement;
            return {
              get: (...params: unknown[]) => statement.get(...params),
              all: (...params: unknown[]) => statement.all(...params),
              run: async (..._params: unknown[]) => {
                forkInsertFailed = true;
                throw insertFailure;
              },
            };
          },
        };
      },
    };
    const repo = new SqliteSessionRepo({ env, sqlite: failingSqlite, databasePath });

    let caught: unknown;
    try {
      await repo.fork(sourceMetadata, { cwd: root, id: "cleanup-fork" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SqliteOperationCleanupError);
    if (!(caught instanceof SqliteOperationCleanupError)) {
      throw new Error("expected fork cleanup failure");
    }
    expect(caught.cleanupError).toBe(rollbackFailure);
    expect(caught.operationError).toBeInstanceOf(SessionError);
    expect((caught.operationError as SessionError).cause).toBe(insertFailure);
  });
});

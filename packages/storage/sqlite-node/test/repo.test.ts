import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionStorage, SessionTreeEntry } from "@synthryn/sypi-agent-core";
import { afterEach, describe, expect, it } from "vitest";
import { NodeExecutionEnv } from "../../../agent/src/node.ts";
import {
  createNodeSqliteFactory,
  type SqliteDatabase,
  type SqliteDatabaseFactory,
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
});

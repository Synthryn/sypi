import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionTreeEntry } from "@synthryn/sypi-agent-core";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyMigrations,
  createNodeSqliteFactory,
  SqliteSessionStorage,
  type SqliteDatabase,
} from "../src/index.ts";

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

/** Drains the microtask queue until `predicate` holds. This avoids a sleep.
 *  The function waits on queued work, with a cap so a wrong assertion fails
 *  fast rather than hanging. */
async function flushUntil(predicate: () => boolean, maxTicks = 50): Promise<void> {
  for (let i = 0; i < maxTicks && !predicate(); i += 1) await Promise.resolve();
}

const tempDirs: string[] = [];

function createTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-sqlite-append-concurrency-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

function customEntry(id: string): SessionTreeEntry {
  return {
    type: "custom",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    customType: "test-entry",
    data: { id },
  };
}

class IterationCountingMap<TKey, TValue> extends Map<TKey, TValue> {
  iterations = 0;

  override [Symbol.iterator](): IterableIterator<[TKey, TValue]> {
    this.iterations += 1;
    return super[Symbol.iterator]();
  }
}

describe("SqliteSessionStorage.appendEntry: concurrent calls", () => {
  it("a failing append cannot revert another append's already-committed state", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");
    const realDb = await createNodeSqliteFactory().open(databasePath);
    await applyMigrations(realDb);

    // Wraps the real db so the FIRST transaction() call (entryA's) pauses on a
    // deferred we control, then fails, while every call records whether another
    // transaction was already in flight when it started.
    let transactionCount = 0;
    let inFlight = false;
    let overlapDetected = false;
    const gate = createDeferred<void>();
    const db: SqliteDatabase = {
      exec: (sql) => realDb.exec(sql),
      prepare: (sql) => realDb.prepare(sql),
      close: () => realDb.close(),
      async transaction<T>(fn: () => Promise<T>): Promise<T> {
        if (inFlight) overlapDetected = true;
        inFlight = true;
        const callNumber = transactionCount++;
        try {
          if (callNumber === 0) {
            await gate.promise;
            throw new Error("simulated transient failure for the first append");
          }
          return await realDb.transaction(fn);
        } finally {
          inFlight = false;
        }
      },
    };

    const storage = await SqliteSessionStorage.create(db, databasePath, {
      cwd: root,
      sessionId: "session-1",
    });
    const cachedEntries = new IterationCountingMap<string, SessionTreeEntry>();
    Reflect.set(storage, "byId", cachedEntries);
    const entryA = customEntry("entry-a");
    const entryB = customEntry("entry-b");

    const appendA = storage.appendEntry(entryA);
    const appendB = storage.appendEntry(entryB);

    await flushUntil(() => transactionCount >= 1);
    // appendEntry serializes: entryB's transaction must not start while
    // entryA's (failing) one is still pending.
    expect(transactionCount).toBe(1);

    gate.resolve();
    await expect(appendA).rejects.toThrow(/Failed to append SQLite session entry/u);
    await expect(appendB).resolves.toBeUndefined();

    expect(transactionCount).toBe(2);
    expect(overlapDetected).toBe(false);
    expect(cachedEntries.iterations).toBe(0);

    // The failing append never reached the DB; the succeeding one did.
    const rows = await realDb
      .prepare("SELECT id FROM session_entries WHERE session_id = ? ORDER BY entry_seq")
      .all<{ id: string }>("session-1");
    expect(rows).toEqual([{ id: entryB.id }]);

    // The in-memory view must agree with what actually landed in the DB.
    const sessionRow = await realDb
      .prepare("SELECT active_leaf_id FROM sessions WHERE id = ?")
      .get<{ active_leaf_id: string | null }>("session-1");
    expect(sessionRow?.active_leaf_id).toBe(entryB.id);
    expect(await storage.getLeafId()).toBe(sessionRow?.active_leaf_id);
    expect(await storage.getEntries()).toEqual([entryB]);

    await db.close();
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations, createNodeSqliteFactory, SqliteSessionStorage } from "../src/index.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-sqlite-cross-connection-race-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

interface WorkerResult {
  ok: boolean;
  error?: string;
}

function isWorkerResult(value: unknown): value is WorkerResult {
  if (typeof value !== "object" || value === null) return false;
  return typeof (value as Record<string, unknown>).ok === "boolean";
}

const workerUrl = new URL("./helpers/append-race-worker.ts", import.meta.url);

function runAppendWorker(
  databasePath: string,
  sessionId: string,
  parentId: string,
  entryPrefix: string,
  appendCount: number,
  startBarrier: SharedArrayBuffer,
): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData: { databasePath, sessionId, parentId, entryPrefix, appendCount, startBarrier },
    });
    worker.once("message", (message: unknown) => {
      if (!isWorkerResult(message)) {
        reject(new Error("append-race-worker: malformed result message"));
        return;
      }
      resolve(message);
      void worker.terminate();
    });
    worker.once("error", reject);
  });
}

describe("SqliteSessionStorage.appendEntry: two independent connections", () => {
  // Regression test for a deferred-BEGIN race (finding #1): two
  // SqliteSessionStorage instances backed by two separate connections can
  // both read session_sequences.next_seq before either commits, then both
  // try to insert that same entry_seq - one dies with a spurious "Failed to
  // append" even though nothing about the append was actually invalid.
  //
  // Both workers open their connection and rendezvous on a shared Atomics
  // barrier before their append loops, so the loops run genuinely
  // concurrently on two real OS threads from the same starting instant
  // instead of racing from staggered connection-open/migration-check
  // startup, which otherwise mostly serializes them and hides the bug.
  //
  // With BEGIN IMMEDIATE (src/index.ts, src/runtime-adapter.ts) the second
  // connection's transaction blocks on the write lock until the first
  // commits, then reads the now-current next_seq: no spurious failure, no
  // duplicate or skipped entry_seq, regardless of how the two threads
  // actually interleave.
  it("never collide on entry_seq under real concurrent load", async () => {
    const root = createTempDir();
    const databasePath = join(root, "sessions.sqlite");

    const setupDb = await createNodeSqliteFactory().open(databasePath);
    await setupDb.exec("PRAGMA journal_mode=WAL");
    await applyMigrations(setupDb);
    const setupStorage = await SqliteSessionStorage.create(setupDb, databasePath, {
      cwd: root,
      sessionId: "race-session",
    });
    await setupStorage.appendEntry({
      type: "custom",
      id: "root",
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      customType: "test-entry",
      data: {},
    });
    await setupStorage.cleanup();

    const perWorkerAppends = 25;
    const startBarrier = new SharedArrayBuffer(4);
    const [resultA, resultB] = await Promise.all([
      runAppendWorker(
        databasePath,
        "race-session",
        "root",
        "worker-a",
        perWorkerAppends,
        startBarrier,
      ),
      runAppendWorker(
        databasePath,
        "race-session",
        "root",
        "worker-b",
        perWorkerAppends,
        startBarrier,
      ),
    ]);

    expect(resultA.ok, resultA.error).toBe(true);
    expect(resultB.ok, resultB.error).toBe(true);

    const verifyDb = await createNodeSqliteFactory().open(databasePath);
    try {
      const rows = await verifyDb
        .prepare("SELECT entry_seq FROM session_entries WHERE session_id = ? ORDER BY entry_seq")
        .all<{ entry_seq: number }>("race-session");
      const seqs = rows.map((row) => row.entry_seq);
      const expectedCount = 1 + perWorkerAppends * 2;
      // Sequential, gap-free, duplicate-free: the two connections' appends
      // interleaved but never overwrote or skipped an entry_seq.
      expect(seqs).toEqual(Array.from({ length: expectedCount }, (_, i) => i + 1));

      const sequenceRow = await verifyDb
        .prepare("SELECT next_seq FROM session_sequences WHERE session_id = ?")
        .get<{ next_seq: number }>("race-session");
      expect(sequenceRow?.next_seq).toBe(expectedCount + 1);
    } finally {
      await verifyDb.close();
    }
  });
});

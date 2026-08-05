// Runs inside a real worker thread (its own V8 isolate/OS thread) so a second,
// fully independent SqliteDatabase connection can genuinely block on SQLite's
// write lock instead of just interleaving promises on one event loop. Node's
// synchronous node:sqlite driver can only be raced this way: two connections on
// the same JS thread can't both hold a transaction open at once.
import { parentPort, workerData } from "node:worker_threads";
import type { SessionTreeEntry } from "@synthryn/sypi-agent-core";
import { createNodeSqliteFactory, SqliteSessionStorage } from "../../src/index.ts";

interface AppendRaceWorkerData {
  databasePath: string;
  sessionId: string;
  parentId: string;
  entryPrefix: string;
  appendCount: number;
  // Backs a 2-party Atomics rendezvous: both workers open their connection and
  // storage first, then wait here so the append loops below start at the same
  // instant on two real OS threads instead of racing from staggered startup
  // (connection open + migration check + storage load), which otherwise masks
  // the window this test targets.
  startBarrier: SharedArrayBuffer;
}

interface WorkerResult {
  ok: boolean;
  error?: string;
}

function isAppendRaceWorkerData(value: unknown): value is AppendRaceWorkerData {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.databasePath === "string" &&
    typeof candidate.sessionId === "string" &&
    typeof candidate.parentId === "string" &&
    typeof candidate.entryPrefix === "string" &&
    typeof candidate.appendCount === "number" &&
    candidate.startBarrier instanceof SharedArrayBuffer
  );
}

function rendezvous(barrier: SharedArrayBuffer): void {
  const counter = new Int32Array(barrier);
  const arrived = Atomics.add(counter, 0, 1) + 1;
  if (arrived === 1) {
    Atomics.wait(counter, 0, 1, 5000);
  } else {
    Atomics.notify(counter, 0, 1);
  }
}

async function run(data: AppendRaceWorkerData): Promise<void> {
  const db = await createNodeSqliteFactory().open(data.databasePath);
  try {
    // Mirrors SqliteSessionRepo's configureSqliteDatabase(): a connection opened
    // directly (bypassing the repo) defaults to busy_timeout=0, so a second
    // writer fails instantly on lock contention instead of waiting - masking
    // exactly the behavior this test exists to exercise.
    await db.exec("PRAGMA journal_mode=WAL");
    await db.exec("PRAGMA synchronous=FULL");
    await db.exec("PRAGMA busy_timeout=5000");
    const storage = await SqliteSessionStorage.open(db, {
      id: data.sessionId,
      createdAt: "2026-01-01T00:00:00.000Z",
      cwd: "/",
      path: data.databasePath,
    });
    rendezvous(data.startBarrier);
    let parentId = data.parentId;
    for (let i = 0; i < data.appendCount; i++) {
      const id = `${data.entryPrefix}-${i}`;
      const entry: SessionTreeEntry = {
        type: "custom",
        id,
        parentId,
        timestamp: new Date().toISOString(),
        customType: "test-entry",
        data: { i },
      };
      await storage.appendEntry(entry);
      parentId = id;
    }
  } finally {
    await db.close();
  }
}

const port = parentPort;
if (!port) {
  throw new Error("append-race-worker requires parentPort");
}

void (async () => {
  try {
    if (!isAppendRaceWorkerData(workerData)) {
      throw new Error("append-race-worker: missing or malformed workerData");
    }
    await run(workerData);
    port.postMessage({ ok: true } satisfies WorkerResult);
  } catch (error) {
    port.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    } satisfies WorkerResult);
  }
})();

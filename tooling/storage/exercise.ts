/**
 * Exercise the session storage backend end to end on whatever runtime is
 * executing it: open through core's factory, migrate, create a session, write
 * and read an entry, list and delete. The report carries counts, not verdicts —
 * the runner decides what they must be.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { SqliteSessionRepo, type SqliteSessionRepoEnv } from "@synthryn/sypi-storage-sqlite-node";
import { storageSqliteFactory } from "../../packages/coding-agent/src/core/sqlite.ts";

export interface StorageExerciseReport {
  readonly runtime: "bun" | "node";
  readonly runtimeVersion: string;
  /** True inside a `bun build --compile` binary, whose entry lives in Bun's virtual filesystem. */
  readonly compiled: boolean;
  readonly sessionId: string;
  /** Entries read back from the created session; the exercise writes one. */
  readonly entries: number;
  /** Sessions listed after the create, then after the delete. */
  readonly listed: number;
  readonly remaining: number;
}

/** The three filesystem answers the repo needs, served by the local disk. */
function localEnv(): SqliteSessionRepoEnv {
  return {
    async absolutePath(path) {
      return { ok: true, value: resolve(path) };
    },
    async createDir(path) {
      mkdirSync(path, { recursive: true });
      return { ok: true, value: undefined };
    },
    async exists(path) {
      return { ok: true, value: existsSync(path) };
    },
  };
}

async function cleanupStorage(storage: object): Promise<void> {
  const closable = storage as { cleanup?: () => Promise<void> };
  if (typeof closable.cleanup === "function") await closable.cleanup();
}

export async function exerciseSessionStorage(root: string): Promise<StorageExerciseReport> {
  const repo = new SqliteSessionRepo({
    env: localEnv(),
    sqlite: storageSqliteFactory(),
    databasePath: join(root, "sessions.sqlite"),
  });

  const session = await repo.create({ cwd: root });
  const message: AgentMessage = {
    role: "user",
    content: [{ type: "text", text: "storage probe" }],
    timestamp: Date.now(),
  };
  await session.appendMessage(message);
  const entries = (await session.getEntries()).length;
  const metadata = await session.getMetadata();
  await cleanupStorage(session.getStorage());

  const listed = (await repo.list({ cwd: root })).length;
  await repo.delete(metadata);
  const remaining = (await repo.list({ cwd: root })).length;

  const bunVersion = process.versions["bun"];
  return {
    runtime: typeof bunVersion === "string" ? "bun" : "node",
    runtimeVersion: bunVersion ?? process.versions.node,
    compiled: import.meta.url.includes("/$bunfs/"),
    sessionId: metadata.id,
    entries,
    listed,
    remaining,
  };
}

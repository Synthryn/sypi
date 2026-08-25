/**
 * The session storage backend on core's SQLite seam, measured on three runtime
 * paths: this process (Node), Bun from source, and a `bun build --compile`
 * binary run from a directory with no checkout beside it. The Bun legs are
 * skipped when Bun is not installed; CI installs it, so they are real there.
 * Cross-platform coverage belongs to the release matrix, not this suite.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SqliteBindError, type StorageDatabase, storageSqliteFactory } from "../src/core/sqlite.ts";
import { InMemoryStore, openStore } from "../../extensions/optional/sypi-memory/src/store.ts";
import {
  exerciseSessionStorage,
  type StorageExerciseReport,
} from "../../../tooling/storage/exercise.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ENTRY = join(ROOT, "tooling", "storage", "probe.ts");
const MIGRATION = join(
  ROOT,
  "packages",
  "storage",
  "sqlite-node",
  "src",
  "sqlite",
  "migrations",
  "001_initial.sql",
);

function bunAvailable(): boolean {
  const probe = spawnSync("bun", ["--version"], { encoding: "utf8" });
  return probe.status === 0;
}

const HAS_BUN = bunAvailable();

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-storage-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

async function withDatabase(fn: (db: StorageDatabase) => Promise<void>): Promise<void> {
  const db = await storageSqliteFactory().open(join(tempDir(), "adapter.sqlite"));
  try {
    await fn(db);
  } finally {
    await db.close();
  }
}

describe("storage adapter on the core seam", () => {
  it("runs a multi-statement script, keeping semicolons inside literals and comments", async () => {
    await withDatabase(async (db) => {
      await db.exec(`
        -- line comment; not a boundary
        CREATE TABLE a(x TEXT);
        /* block; comment */
        CREATE TABLE b(y TEXT);
        INSERT INTO a(x) VALUES ('semi;colon');
      `);
      expect(await db.prepare("SELECT x FROM a").get<{ x: string }>()).toEqual({ x: "semi;colon" });
      const tables = await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all<{ name: string }>();
      expect(tables.map((t) => t.name)).toEqual(["a", "b"]);
    });
  });

  it("reports changes, commits a transaction, and rolls one back", async () => {
    await withDatabase(async (db) => {
      await db.exec("CREATE TABLE t(id TEXT PRIMARY KEY)");
      const result = await db.prepare("INSERT INTO t(id) VALUES (?)").run("one");
      expect(result.changes).toBe(1);
      await db.transaction(async () => {
        await db.prepare("INSERT INTO t(id) VALUES (?)").run("two");
      });
      await expect(
        db.transaction(async () => {
          await db.prepare("INSERT INTO t(id) VALUES (?)").run("three");
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      const count = await db.prepare("SELECT count(*) AS n FROM t").get<{ n: number }>();
      expect(count?.n).toBe(2);
    });
  });

  it("refuses a parameter SQLite cannot store, and says which one", async () => {
    await withDatabase(async (db) => {
      await db.exec("CREATE TABLE t(id TEXT)");
      const insert = db.prepare("INSERT INTO t(id) VALUES (?)");
      await expect(insert.run({ $id: "x" })).rejects.toThrow(SqliteBindError);
      await expect(insert.run(undefined)).rejects.toThrow(/parameter 1 is undefined/u);
    });
  });
});

describe("session storage backend, this process", () => {
  it("creates, lists and deletes a session through the core factory", async () => {
    const report = await exerciseSessionStorage(tempDir());
    expect(report.runtime).toBe("node");
    expect(report.entries).toBeGreaterThanOrEqual(1);
    expect(report.listed).toBe(1);
    expect(report.remaining).toBe(0);
  });
});

function runProbe(command: string, args: readonly string[], cwd: string): StorageExerciseReport {
  // A throwaway agent home: no probe may write into the developer's own state.
  const home = mkdtempSync(join(tmpdir(), "sypi-storage-home-"));
  const run = spawnSync(command, [...args], {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, SYPI_CODING_AGENT_DIR: home },
  });
  rmSync(home, { recursive: true, force: true });
  if (run.status !== 0 || run.stdout.trim() === "") {
    throw new Error(`${command} failed (${String(run.status)}): ${run.stderr}`);
  }
  return JSON.parse(run.stdout) as StorageExerciseReport;
}

describe.skipIf(!HAS_BUN)("session storage backend under Bun", () => {
  it("works from the source path", () => {
    const report = runProbe("bun", [ENTRY, tempDir()], ROOT);
    expect(report.runtime).toBe("bun");
    expect(report.entries).toBeGreaterThanOrEqual(1);
    expect(report.listed).toBe(1);
    expect(report.remaining).toBe(0);
  }, 120_000);
});

describe.skipIf(!HAS_BUN)("session storage backend in the compiled binary", () => {
  let workspace: string;
  let binary: string;

  beforeAll(() => {
    // Compiled into a directory of its own: a release binary has no checkout
    // beside it, and the compiler's scratch file must never land in this tree.
    workspace = mkdtempSync(join(tmpdir(), "sypi-storage-bin-"));
    binary = join(workspace, "storage-probe");
    const stage = mkdtempSync(join(tmpdir(), "sypi-storage-stage-"));
    try {
      // The migration schema rides along as a compile input, the same way the
      // release build embeds its assets; the loader finds it on
      // `Bun.embeddedFiles` when the migrations directory is not on disk.
      const staged = join(stage, "001_initial.sql");
      copyFileSync(MIGRATION, staged);
      execFileSync("bun", ["build", "--compile", ENTRY, staged, "--outfile", binary], {
        cwd: stage,
        stdio: "pipe",
        timeout: 300_000,
      });
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }, 300_000);

  afterAll(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it("runs the whole session flow with no checkout beside it", () => {
    const report = runProbe(binary, [join(workspace, "data")], workspace);
    expect(report.runtime).toBe("bun");
    expect(report.compiled).toBe(true);
    expect(report.entries).toBeGreaterThanOrEqual(1);
    expect(report.listed).toBe(1);
    expect(report.remaining).toBe(0);
  }, 120_000);
});

describe("memory store degradation", () => {
  it("falls back to the in-memory store with a notice when the database cannot open", async () => {
    const blocker = join(tempDir(), "blocker");
    writeFileSync(blocker, "");
    const opened = await openStore(join(blocker, "impossible", "memory.db"), 4);
    expect(opened.store).toBeInstanceOf(InMemoryStore);
    expect(opened.notice).toMatch(/^natives: /u);
    opened.store.close();
  }, 60_000);
});

describe("driver roster", () => {
  it("carries no trace of the N-API driver that aborts under Bun", () => {
    const manifests = [
      "package.json",
      "package-lock.json",
      ...globSync("packages/*/package.json", { cwd: ROOT }),
      ...globSync("packages/storage/*/package.json", { cwd: ROOT }),
      ...globSync("packages/extensions/**/package.json", { cwd: ROOT }),
    ];
    for (const manifest of manifests) {
      const text = readFileSync(join(ROOT, manifest), "utf8");
      expect(text.includes("better-sqlite3"), `${manifest} must not name it`).toBe(false);
    }
  });
});

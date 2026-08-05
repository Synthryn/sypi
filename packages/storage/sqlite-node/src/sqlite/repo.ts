import type { Session, SessionStorage, SessionTreeEntry } from "@synthryn/sypi-agent-core";
import {
  createSessionId,
  getEntriesToFork,
  getFileSystemResultOrThrow,
  SessionError,
  toSession,
} from "@synthryn/sypi-agent-core";
import { applyMigrations } from "./migrations.ts";
import { SqliteSessionStorage } from "./storage/index.ts";
import { rowToMetadata, type SessionRow } from "./storage/sessions.ts";
import type {
  SqliteDatabase,
  SqliteDatabaseFactory,
  SqliteSessionCreateOptions,
  SqliteSessionListOptions,
  SqliteSessionMetadata,
  SqliteSessionRepoApi,
  SqliteSessionRepoEnv,
} from "./types.ts";

function getParentPath(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const lastSlash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (lastSlash < 0) return ".";
  if (lastSlash === 0) return normalized.slice(0, 1);
  return normalized.slice(0, lastSlash);
}

async function configureSqliteDatabase(db: SqliteDatabase): Promise<void> {
  await db.exec("PRAGMA journal_mode=WAL");
  await db.exec("PRAGMA synchronous=FULL");
  await db.exec("PRAGMA busy_timeout=5000");
}

async function cleanupSessionStorage(storage: SessionStorage): Promise<void> {
  const maybeClosable = storage as SessionStorage & { cleanup?: () => Promise<void> };
  if (typeof maybeClosable.cleanup === "function") {
    await maybeClosable.cleanup();
  }
}

export class SqliteSessionRepo implements SqliteSessionRepoApi {
  private readonly env: SqliteSessionRepoEnv;
  private readonly sqlite: SqliteDatabaseFactory;
  private readonly databasePathInput: string;
  private databasePath: string | undefined;

  constructor(options: {
    env: SqliteSessionRepoEnv;
    sqlite: SqliteDatabaseFactory;
    databasePath: string;
  }) {
    this.env = options.env;
    this.sqlite = options.sqlite;
    this.databasePathInput = options.databasePath;
  }

  private async getDatabasePath(): Promise<string> {
    if (!this.databasePath) {
      this.databasePath = getFileSystemResultOrThrow(
        await this.env.absolutePath(this.databasePathInput),
        `Failed to resolve SQLite sessions database ${this.databasePathInput}`,
      );
    }
    return this.databasePath;
  }

  private async ensureDatabaseDir(): Promise<void> {
    const path = await this.getDatabasePath();
    const directory = getParentPath(path);
    getFileSystemResultOrThrow(
      await this.env.createDir(directory, { recursive: true }),
      `Failed to create SQLite sessions directory ${directory}`,
    );
  }

  private async openDatabase(): Promise<SqliteDatabase> {
    await this.ensureDatabaseDir();
    const db = await this.sqlite.open(await this.getDatabasePath());
    try {
      await configureSqliteDatabase(db);
      await applyMigrations(db);
      return db;
    } catch (error) {
      await db.close();
      throw error;
    }
  }

  async create(options: SqliteSessionCreateOptions): Promise<Session<SqliteSessionMetadata>> {
    const db = await this.openDatabase();
    try {
      const id = options.id ?? createSessionId();
      const storage = await SqliteSessionStorage.create(db, await this.getDatabasePath(), {
        cwd: options.cwd,
        sessionId: id,
        parentSessionId: options.parentSessionId,
        metadata: options.metadata,
      });
      return toSession(storage);
    } catch (error) {
      await db.close();
      throw error;
    }
  }

  async open(metadata: SqliteSessionMetadata): Promise<Session<SqliteSessionMetadata>> {
    if (
      !getFileSystemResultOrThrow(
        await this.env.exists(metadata.path),
        `Failed to check database ${metadata.path}`,
      )
    ) {
      throw new SessionError("not_found", `Session not found: ${metadata.id}`);
    }
    const db = await this.openDatabase();
    try {
      const storage = await SqliteSessionStorage.open(db, metadata);
      return toSession(storage);
    } catch (error) {
      await db.close();
      throw error;
    }
  }

  async list(options: SqliteSessionListOptions = {}): Promise<SqliteSessionMetadata[]> {
    const path = await this.getDatabasePath();
    if (
      !getFileSystemResultOrThrow(await this.env.exists(path), `Failed to check database ${path}`)
    ) {
      return [];
    }
    const db = await this.openDatabase();
    try {
      const rows = options.cwd
        ? await db
            .prepare(
              "SELECT id, created_at, metadata, cwd, parent_session_id, active_leaf_id FROM sessions WHERE cwd = ? ORDER BY created_at DESC",
            )
            .all<SessionRow>(options.cwd)
        : await db
            .prepare(
              "SELECT id, created_at, metadata, cwd, parent_session_id, active_leaf_id FROM sessions ORDER BY created_at DESC",
            )
            .all<SessionRow>();
      return rows.flatMap((row) => {
        try {
          return [rowToMetadata(row, path)];
        } catch {
          // Keep JSONL-like permissive resume behavior: one session with corrupt
          // metadata JSON must not hide every other session from list().
          return [];
        }
      });
    } finally {
      await db.close();
    }
  }

  /** Deletes every row for a session across all tables. Returns the `sessions` row's own delete count. */
  private async deleteSessionRows(db: SqliteDatabase, sessionId: string): Promise<number> {
    await db.prepare("DELETE FROM branch_entries WHERE session_id = ?").run(sessionId);
    await db.prepare("DELETE FROM session_entries WHERE session_id = ?").run(sessionId);
    await db.prepare("DELETE FROM entry_materialized WHERE session_id = ?").run(sessionId);
    await db.prepare("DELETE FROM session_materialized WHERE session_id = ?").run(sessionId);
    await db.prepare("DELETE FROM session_sequences WHERE session_id = ?").run(sessionId);
    const result = await db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return result.changes;
  }

  async delete(metadata: SqliteSessionMetadata): Promise<void> {
    // Mirrors open()/list(): a missing database file has no session to delete, and
    // opening it (which creates the file plus the migrations schema) would leave
    // that empty file behind as a side effect of an operation that should be a no-op.
    if (
      !getFileSystemResultOrThrow(
        await this.env.exists(metadata.path),
        `Failed to check database ${metadata.path}`,
      )
    ) {
      throw new SessionError("not_found", `Session not found: ${metadata.id}`);
    }
    const db = await this.openDatabase();
    try {
      await db.transaction(async () => {
        const changes = await this.deleteSessionRows(db, metadata.id);
        if (changes === 0) {
          throw new SessionError("not_found", `Session not found: ${metadata.id}`);
        }
      });
    } finally {
      await db.close();
    }
  }

  async fork(
    sourceMetadata: SqliteSessionMetadata,
    options: SqliteSessionCreateOptions & {
      entryId?: string;
      position?: "before" | "at";
      id?: string;
    },
  ): Promise<Session<SqliteSessionMetadata>> {
    const source = await this.open(sourceMetadata);
    let forkedEntries: SessionTreeEntry[];
    try {
      forkedEntries = await getEntriesToFork(source.getStorage(), options);
    } finally {
      await cleanupSessionStorage(source.getStorage());
    }
    const db = await this.openDatabase();
    const id = options.id ?? createSessionId();
    try {
      const storage = await SqliteSessionStorage.create(db, await this.getDatabasePath(), {
        cwd: options.cwd,
        sessionId: id,
        parentSessionId: options.parentSessionId ?? sourceMetadata.id,
        metadata: options.metadata ?? sourceMetadata.metadata,
      });
      for (const entry of forkedEntries) {
        await storage.appendEntry(entry);
      }
      return toSession(storage);
    } catch (error) {
      // create() and each appendEntry commit separately (SQLite has no true nested
      // transactions here, since appendEntry opens its own), so a failure partway
      // through can leave the new session id, its sequence/materialized rows, or
      // some but not all forked entries committed. Roll all of it back so the id
      // is free to retry instead of failing forever on a primary-key conflict.
      try {
        await db.transaction(() => this.deleteSessionRows(db, id));
      } catch {
        // Best-effort rollback; the original fork failure below is what matters.
      }
      await db.close();
      throw error;
    }
  }
}

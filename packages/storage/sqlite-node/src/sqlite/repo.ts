import {
  type Session,
  type SessionStorage,
  type SessionTreeEntry,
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

export class SqliteOperationCleanupError extends Error {
  readonly operationError: unknown;
  readonly cleanupError: unknown;

  constructor(message: string, operationError: unknown, cleanupError: unknown) {
    super(message, { cause: cleanupError });
    this.name = "SqliteOperationCleanupError";
    this.operationError = operationError;
    this.cleanupError = cleanupError;
  }
}

async function rethrowAfterCleanup(
  operationError: unknown,
  cleanup: () => Promise<void>,
  message: string,
): Promise<never> {
  try {
    await cleanup();
  } catch (cleanupError) {
    throw new SqliteOperationCleanupError(message, operationError, cleanupError);
  }
  throw operationError;
}

async function runWithCleanup<T>(
  operation: () => Promise<T>,
  cleanup: () => Promise<void>,
  message: string,
): Promise<T> {
  let result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown };
  try {
    result = { ok: true, value: await operation() };
  } catch (error) {
    result = { ok: false, error };
  }
  try {
    await cleanup();
  } catch (cleanupError) {
    if (!result.ok) {
      throw new SqliteOperationCleanupError(message, result.error, cleanupError);
    }
    throw cleanupError;
  }
  if (!result.ok) throw result.error;
  return result.value;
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
      return rethrowAfterCleanup(
        error,
        () => db.close(),
        "SQLite database setup and close both failed",
      );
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
      return rethrowAfterCleanup(
        error,
        () => db.close(),
        "SQLite session create and close both failed",
      );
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
      return rethrowAfterCleanup(
        error,
        () => db.close(),
        "SQLite session open and close both failed",
      );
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
    return runWithCleanup(
      async () => {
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
      },
      () => db.close(),
      "SQLite session list and close both failed",
    );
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
    await runWithCleanup(
      async () => {
        await db.transaction(async () => {
          const changes = await this.deleteSessionRows(db, metadata.id);
          if (changes === 0) {
            throw new SessionError("not_found", `Session not found: ${metadata.id}`);
          }
        });
      },
      () => db.close(),
      "SQLite session delete and close both failed",
    );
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
    const forkedEntries = await runWithCleanup(
      () => getEntriesToFork(source.getStorage(), options),
      () => cleanupSessionStorage(source.getStorage()),
      "SQLite source fork read and cleanup both failed",
    );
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
      const cleanupErrors: unknown[] = [];
      try {
        await db.transaction(() => this.deleteSessionRows(db, id));
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      try {
        await db.close();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      if (cleanupErrors.length > 0) {
        const cleanupError =
          cleanupErrors.length === 1
            ? cleanupErrors[0]
            : new AggregateError(cleanupErrors, `multiple SQLite fork cleanup failures for ${id}`);
        throw new SqliteOperationCleanupError(
          `SQLite fork and cleanup both failed for ${id}`,
          error,
          cleanupError,
        );
      }
      throw error;
    }
  }
}

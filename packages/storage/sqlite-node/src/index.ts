// node:sqlite is imported lazily where a database is opened: Bun has no such
// builtin, and a top-level import would keep every other export in this
// package from loading there.
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type {
  SqliteDatabase,
  SqliteDatabaseFactory,
  SqliteRunResult,
  SqliteStatement,
} from "./sqlite/types.ts";
import { SqliteTransactionError } from "./runtime-adapter.ts";

export * from "./runtime-adapter.ts";

function isNamedParameters(value: unknown): value is Record<string, SQLInputValue> {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return false;
  return true;
}

class NodeSqliteStatement implements SqliteStatement {
  private readonly statement: ReturnType<DatabaseSync["prepare"]>;

  constructor(statement: ReturnType<DatabaseSync["prepare"]>) {
    this.statement = statement;
  }

  async run(...params: unknown[]): Promise<SqliteRunResult> {
    const [first, ...rest] = params;
    const result = isNamedParameters(first)
      ? this.statement.run(first, ...(rest as SQLInputValue[]))
      : this.statement.run(...(params as SQLInputValue[]));
    return {
      changes: Number(result.changes),
      lastInsertRowid:
        result.lastInsertRowid === undefined ? undefined : Number(result.lastInsertRowid),
    };
  }

  async get<TRow extends object>(...params: unknown[]): Promise<TRow | undefined> {
    const [first, ...rest] = params;
    return (
      isNamedParameters(first)
        ? this.statement.get(first, ...(rest as SQLInputValue[]))
        : this.statement.get(...(params as SQLInputValue[]))
    ) as TRow | undefined;
  }

  async all<TRow extends object>(...params: unknown[]): Promise<TRow[]> {
    const [first, ...rest] = params;
    return (
      isNamedParameters(first)
        ? this.statement.all(first, ...(rest as SQLInputValue[]))
        : this.statement.all(...(params as SQLInputValue[]))
    ) as TRow[];
  }
}

class NodeSqliteDatabase implements SqliteDatabase {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    return new NodeSqliteStatement(this.db.prepare(sql));
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    // IMMEDIATE, not deferred: a deferred BEGIN lets two connections both read
    // pre-write state (e.g. session_sequences.next_seq) on the same snapshot, then
    // race to write it. IMMEDIATE takes the write lock up front, so a second writer
    // blocks (per busy_timeout) until the first commits and only then reads current
    // state, instead of writing a stale read and failing on commit.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = await fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch (rollbackError) {
        // A failed ROLLBACK may leave the transaction open, so the caller must
        // not be told the work merely failed and the connection is reusable.
        throw new SqliteTransactionError("SQLite transaction rollback failed", {
          cause: rollbackError,
          transactionError: error,
        });
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export function createNodeSqliteFactory(): SqliteDatabaseFactory {
  return {
    async open(path: string): Promise<SqliteDatabase> {
      const { DatabaseSync } = await import("node:sqlite");
      return new NodeSqliteDatabase(new DatabaseSync(path));
    },
  };
}

// Re-export the SQLite session storage backend and types so this package is a complete node-sqlite backend.
export * from "./sqlite/index.ts";

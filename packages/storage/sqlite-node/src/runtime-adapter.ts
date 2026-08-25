import type {
  SqliteDatabase,
  SqliteDatabaseFactory,
  SqliteRunResult,
  SqliteStatement,
} from "./sqlite/types.ts";
import { StatementCache } from "./statement-cache.ts";

/** Values accepted by both `node:sqlite` and `bun:sqlite`. */
export type RuntimeSqliteValue = string | number | bigint | Uint8Array | null;

export interface RuntimeSqliteStatement {
  run(...params: readonly RuntimeSqliteValue[]): {
    readonly changes: number | bigint;
    readonly lastInsertRowid: number | bigint;
  };
  get(...params: readonly RuntimeSqliteValue[]): Record<string, unknown> | undefined;
  all(...params: readonly RuntimeSqliteValue[]): Record<string, unknown>[];
}

/** Synchronous database capability shared by the Node and Bun builtins. */
export interface RuntimeSqliteDatabase {
  prepare(sql: string): RuntimeSqliteStatement;
  /** One statement per call; Bun ignores anything after the first. */
  exec(sql: string): void;
  close(): void;
}

export type OpenRuntimeSqlite = (path: string) => Promise<RuntimeSqliteDatabase>;

/** Raised before a runtime driver sees a value it cannot bind. */
export class SqliteBindError extends Error {
  override name = "SqliteBindError";

  constructor(index: number, value: unknown) {
    super(
      `statement parameter ${index + 1} is ${value === undefined ? "undefined" : typeof value} - bind a string, number, bigint, Uint8Array or null`,
    );
  }
}

export class SqliteTransactionError extends Error {
  readonly transactionError: unknown;

  constructor(
    message: string,
    options: { readonly cause: unknown; readonly transactionError: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = "SqliteTransactionError";
    this.transactionError = options.transactionError;
  }
}

/** Raised instead of rounding an integer returned by a runtime SQLite driver. */
export class SqliteIntegerRangeError extends RangeError {
  override name = "SqliteIntegerRangeError";

  constructor(field: "changes" | "lastInsertRowid", value: number | bigint) {
    super(`SQLite ${field} is outside the safe integer range: ${String(value)}`);
  }
}

export function toSafeSqliteInteger(
  value: number | bigint,
  field: "changes" | "lastInsertRowid",
): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new SqliteIntegerRangeError(field, value);
    return value;
  }
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new SqliteIntegerRangeError(field, value);
  }
  return Number(value);
}

function assertBindable(
  params: readonly unknown[],
): asserts params is readonly RuntimeSqliteValue[] {
  for (let index = 0; index < params.length; index += 1) {
    const value = params[index];
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "bigint" ||
      value instanceof Uint8Array
    ) {
      continue;
    }
    throw new SqliteBindError(index, value);
  }
}

function splitStatements(script: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let content = false;
  let index = 0;
  while (index < script.length) {
    const character = script.charAt(index);
    if (character === "'" || character === '"' || character === "`") {
      content = true;
      index += 1;
      while (index < script.length) {
        if (script.charAt(index) !== character) {
          index += 1;
        } else if (script.charAt(index + 1) === character) {
          index += 2;
        } else {
          break;
        }
      }
      index += 1;
    } else if (character === "-" && script.charAt(index + 1) === "-") {
      const end = script.indexOf("\n", index);
      index = end === -1 ? script.length : end + 1;
    } else if (character === "/" && script.charAt(index + 1) === "*") {
      const end = script.indexOf("*/", index + 2);
      index = end === -1 ? script.length : end + 2;
    } else if (character === ";") {
      if (content) statements.push(script.slice(start, index));
      start = index + 1;
      content = false;
      index += 1;
    } else {
      if (!/\s/u.test(character)) content = true;
      index += 1;
    }
  }
  if (content) statements.push(script.slice(start));
  return statements;
}

class RuntimeStatementAdapter implements SqliteStatement {
  private readonly statement: RuntimeSqliteStatement;

  constructor(statement: RuntimeSqliteStatement) {
    this.statement = statement;
  }

  async run(...params: unknown[]): Promise<SqliteRunResult> {
    assertBindable(params);
    const result = this.statement.run(...params);
    return {
      changes: toSafeSqliteInteger(result.changes, "changes"),
      lastInsertRowid: toSafeSqliteInteger(result.lastInsertRowid, "lastInsertRowid"),
    };
  }

  async get<TRow extends object>(...params: unknown[]): Promise<TRow | undefined> {
    assertBindable(params);
    return this.statement.get(...params) as TRow | undefined;
  }

  async all<TRow extends object>(...params: unknown[]): Promise<TRow[]> {
    assertBindable(params);
    return this.statement.all(...params) as TRow[];
  }
}

class RuntimeDatabaseAdapter implements SqliteDatabase {
  private readonly database: RuntimeSqliteDatabase;
  private readonly statements = new StatementCache<SqliteStatement>();

  constructor(database: RuntimeSqliteDatabase) {
    this.database = database;
  }

  async exec(sql: string): Promise<void> {
    for (const statement of splitStatements(sql)) this.database.exec(statement);
  }

  prepare(sql: string): SqliteStatement {
    return this.statements.get(sql, () => new RuntimeStatementAdapter(this.database.prepare(sql)));
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    // IMMEDIATE, not deferred: a deferred BEGIN lets two connections both read
    // pre-write state (e.g. session_sequences.next_seq) on the same snapshot, then
    // race to write it. IMMEDIATE takes the write lock up front, so a second writer
    // blocks (per busy_timeout) until the first commits and only then reads current
    // state, instead of writing a stale read and failing on commit.
    this.database.exec("begin immediate");
    try {
      const result = await fn();
      this.database.exec("commit");
      return result;
    } catch (error) {
      try {
        this.database.exec("rollback");
      } catch (rollbackError) {
        throw new SqliteTransactionError("SQLite transaction rollback failed", {
          cause: rollbackError,
          transactionError: error,
        });
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.statements.clear();
    this.database.close();
  }
}

/** Adapt a selected synchronous runtime driver to the shared session-storage contract. */
export function createRuntimeSqliteFactory(open: OpenRuntimeSqlite): SqliteDatabaseFactory {
  return {
    async open(path: string): Promise<SqliteDatabase> {
      return new RuntimeDatabaseAdapter(await open(path));
    },
  };
}

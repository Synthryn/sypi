/**
 * jardopi-mysql/db — the mysql2 execution path.
 *
 * Two of the five read-only layers live here, and both are easy to erase by
 * accident:
 *
 *  - `multipleStatements: false` is set EXPLICITLY. It is already the mysql2
 *    default, but it is stated here because it is a security control, not a
 *    preference: it makes the server reject a stacked second statement. The
 *    `mysql` CLI cannot offer this (it splits `;` client-side and sends each
 *    statement separately), which is the reason this extension uses the driver.
 *    Do not remove it and do not set it true.
 *
 *  - Every query runs inside `START TRANSACTION READ ONLY` and is always rolled
 *    back. This catches DML that reached the server (error 1792). It does NOT
 *    stop DDL — DDL implicit-commits before executing, ending the transaction
 *    rather than being refused by it. DDL is stopped by gate.ts, not here. That
 *    is a known and deliberate division; it is not a bug to "fix".
 *
 * A fresh connection is used per query and always closed. No pooling: a reused
 * session could carry mutated state (`SET sql_safe_updates=0`, temp tables)
 * from one call into the next.
 */
import type { Connection } from "./config.ts";

/** Hard ceilings the agent cannot exceed, whatever it passes in. */
export const MAX_ROW_LIMIT = 10_000;
export const MAX_TIMEOUT_MS = 120_000;
export const DEFAULT_ROW_LIMIT = 1000;
export const DEFAULT_TIMEOUT_MS = 30_000;

export type QueryOptions = {
  readonly rowLimit?: number | undefined;
  readonly timeoutMs?: number | undefined;
};

export type QueryResult = {
  readonly rows: readonly unknown[];
  readonly fields: readonly string[];
  readonly ms: number;
};

/** Executes gated SQL. Injectable so tests never open a socket. */
export type Runner = (
  conn: Connection,
  password: string,
  sql: string,
  options: QueryOptions,
) => Promise<QueryResult>;

/** Clamp a caller-supplied limit into the permitted range. */
export function clampRowLimit(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0)
    return DEFAULT_ROW_LIMIT;
  return Math.min(Math.floor(requested), MAX_ROW_LIMIT);
}

/** Clamp a caller-supplied timeout into the permitted range. */
export function clampTimeout(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0)
    return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.floor(requested), MAX_TIMEOUT_MS);
}

type Mysql2Connection = {
  query(sql: string): Promise<[unknown, unknown]>;
  end(): Promise<void>;
  destroy(): void;
};

type Mysql2Module = {
  createConnection(config: Record<string, unknown>): Promise<Mysql2Connection>;
};

async function loadMysql2(): Promise<Mysql2Module> {
  const mod = (await import("mysql2/promise")) as unknown as Mysql2Module & {
    default?: Mysql2Module;
  };
  return mod.default ?? mod;
}

/** Column names from a mysql2 field-packet array, best effort. */
function fieldNames(fields: unknown): string[] {
  if (!Array.isArray(fields)) return [];
  return fields.map((f) => {
    if (typeof f === "object" && f !== null && "name" in f) {
      const name = (f as { name: unknown }).name;
      return typeof name === "string" ? name : "";
    }
    return "";
  });
}

/** The real runner. Opens one connection, runs one gated statement, rolls back. */
export const liveRunner: Runner = async (conn, password, sql, options) => {
  const mysql = await loadMysql2();
  const rowLimit = clampRowLimit(options.rowLimit);
  const timeoutMs = clampTimeout(options.timeoutMs);

  const connection = await mysql.createConnection({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password,
    // A schema-less connection selects no default database — the mysql2
    // `database` field is omitted entirely, not sent empty.
    ...(conn.schema !== undefined ? { database: conn.schema } : {}),
    // Security control, not a preference — see the file header.
    multipleStatements: false,
    connectTimeout: timeoutMs,
    dateStrings: true,
  });

  const started = Date.now();
  try {
    // Caps the server applies regardless of what the SQL asks for.
    await connection.query(`SET SESSION sql_select_limit = ${rowLimit}`);
    await connection.query(`SET SESSION max_execution_time = ${timeoutMs}`);
    await connection.query("START TRANSACTION READ ONLY");
    const [rows, fields] = await connection.query(sql);
    return {
      rows: Array.isArray(rows) ? rows : [rows],
      fields: fieldNames(fields),
      ms: Date.now() - started,
    };
  } finally {
    // Always roll back: nothing this extension runs may ever commit.
    try {
      await connection.query("ROLLBACK");
      await connection.end();
    } catch {
      connection.destroy();
    }
  }
};

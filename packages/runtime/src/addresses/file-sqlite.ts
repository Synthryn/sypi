import { Worker } from "node:worker_threads";
import { AddressError } from "./types.ts";

export type SqliteRequest = {
  readonly file: string;
  /** Rows to skip, then rows to return; one more is read to learn whether the result goes on. */
  readonly offset: number;
  readonly limit: number;
} & (
  | { readonly mode: "tables" }
  | {
      readonly mode: "table";
      readonly table: string;
      readonly where?: string | undefined;
      readonly order?: string | undefined;
    }
  | { readonly mode: "sql"; readonly sql: string }
);

export interface SqliteResult {
  readonly columns: string[];
  readonly rows: string[][];
  readonly more: boolean;
}

const LIST_TABLES =
  "SELECT m.name AS \"table\", m.type, (SELECT group_concat(p.name || ' ' || p.type, ', ') FROM pragma_table_info(m.name) p) AS columns FROM sqlite_master m WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name";

/** One SELECT/WITH statement; the connection is also read-only, so a statement that writes fails anyway. */
export function checkSql(input: string): string {
  const sql = input.trim().replace(/;\s*$/u, "");
  if (sql === "" || sql.includes(";")) throw new AddressError("give exactly one SQL statement");
  if (!/^(?:select|with)\b/iu.test(sql))
    throw new AddressError("only SELECT statements are allowed: the database is opened read-only");
  return sql;
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (value instanceof Uint8Array) return `<blob ${value.length} bytes>`;
  const text =
    typeof value === "string" || typeof value === "number" || typeof value === "bigint"
      ? String(value)
      : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Runs the request on this thread; callers go through `querySqlite`, which can abandon a slow one. */
export async function runSqlite(request: SqliteRequest): Promise<SqliteResult> {
  // On demand: importing node:sqlite prints an experimental-feature notice, and only these reads need it.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(request.file, { readOnly: true });
  try {
    let sql: string;
    if (request.mode === "tables") sql = LIST_TABLES;
    else if (request.mode === "sql") sql = checkSql(request.sql);
    else {
      const known = db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')")
        .all();
      if (!known.some((row) => row["name"] === request.table))
        throw new AddressError(
          `no table or view "${request.table}"; the bare database path lists them`,
        );
      for (const clause of [request.where, request.order])
        if (clause?.includes(";")) throw new AddressError("where and order take no ;");
      sql = checkSql(
        `SELECT * FROM "${request.table.replaceAll('"', '""')}"${request.where ? ` WHERE ${request.where}` : ""}${request.order ? ` ORDER BY ${request.order}` : ""}`,
      );
    }
    const statement = db.prepare(sql);
    const columns = statement.columns().map((column) => column.name);
    const rows: string[][] = [];
    let seen = 0;
    let more = false;
    for (const row of statement.iterate()) {
      if (seen++ < request.offset) continue;
      if (rows.length >= request.limit) {
        more = true;
        break;
      }
      rows.push(columns.map((name) => cell(row[name])));
    }
    return { columns, rows, more };
  } catch (error) {
    if (error instanceof Error && /readonly/iu.test(error.message))
      throw new AddressError(
        "only SELECT statements are allowed: the database is opened read-only",
      );
    throw error;
  } finally {
    db.close();
  }
}

/**
 * Runs the request on a worker thread. SQLite cannot be interrupted, so past the deadline the
 * caller gets an answer and the worker is asked to stop; it is abandoned if it cannot.
 */
export function querySqlite(request: SqliteRequest, deadlineMs = 8000): Promise<SqliteResult> {
  // Executor form: this package's lib target predates Promise.withResolvers.
  return new Promise<SqliteResult>((resolve, reject) => {
    const worker = new Worker(new URL("./file-sqlite-worker.ts", import.meta.url), {
      workerData: request,
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new AddressError(`the query ran over ${deadlineMs} ms and was stopped`));
    }, deadlineMs);
    const stop = (): void => {
      clearTimeout(timer);
      void worker.terminate();
    };
    worker.once("message", (reply: { ok: SqliteResult } | { error: string }) => {
      stop();
      if ("ok" in reply) resolve(reply.ok);
      else reject(new AddressError(reply.error));
    });
    worker.once("error", (error: Error) => {
      stop();
      reject(new AddressError(error.message));
    });
  });
}

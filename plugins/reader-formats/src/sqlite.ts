import { spawn } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import type * as Sqlite from "node:sqlite";

export interface QueryRequest {
  readonly file: string;
  readonly sql: string;
  readonly limit: number;
  /** Rows to skip before the `limit` rows returned. */
  readonly offset?: number;
}
export interface QueryResult {
  readonly columns: string[];
  readonly rows: string[][];
  /** True when more rows existed than `limit`. */
  readonly more: boolean;
}

export const LIST_TABLES =
  "SELECT m.name AS \"table\", m.type, (SELECT group_concat(p.name || ' ' || p.type, ', ') FROM pragma_table_info(m.name) p) AS columns FROM sqlite_master m WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name";
const READ_ONLY = /^(?:select|with)\b/iu;
const TABLE_INFO = /^pragma\s+table_info\s*\(\s*(?:'[^']*'|"[^"]*"|\w+)\s*\)$/iu;

/** Accepts one SELECT/WITH statement or PRAGMA table_info; the connection is also opened read-only. */
export function checkSql(input: string): string {
  const sql = input.trim().replace(/;\s*$/u, "");
  if (sql === "" || sql.includes(";")) throw new Error("Provide exactly one SQL statement");
  if (!READ_ONLY.test(sql) && !TABLE_INFO.test(sql))
    throw new Error("Only SELECT statements and PRAGMA table_info(<table>) are allowed");
  return sql;
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (value instanceof Uint8Array) return `<blob ${value.length} bytes>`;
  const text =
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
      ? String(value)
      : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Runs the query on this thread. Use `querySqlite` for the deadline-protected path. */
export async function runQuery(request: QueryRequest): Promise<QueryResult> {
  let sqlite: typeof Sqlite;
  try {
    sqlite = await import("node:sqlite");
  } catch {
    throw new Error("sqlite.query needs Node 22.5 or newer (node:sqlite is unavailable here)");
  }
  // immutable=1: SQLite never creates or touches -wal/-shm files, so reading leaves the workspace unchanged.
  // shortcut: changes still only in a WAL file are not seen, until a checkpoint.
  const db = new sqlite.DatabaseSync(`${pathToFileURL(request.file).href}?immutable=1`, {
    readOnly: true,
  });
  try {
    const statement = db.prepare(checkSql(request.sql));
    const columns = statement.columns().map((column) => column.name);
    const rows: string[][] = [];
    let more = false;
    let skip = request.offset ?? 0;
    for (const row of statement.iterate()) {
      if (skip > 0) {
        skip--;
        continue;
      }
      if (rows.length >= request.limit) {
        more = true;
        break;
      }
      rows.push(columns.map((name) => cell(row[name])));
    }
    return { columns, rows, more };
  } finally {
    db.close();
  }
}

/** argv marker: the bundle re-enters itself to run one query in a killable child process. */
const QUERY_FLAG = "--sqlite-query";
const MAX_REPLY_BYTES = 1024 * 1024;

/** Runs the query in a child process; SQLite cannot be interrupted in-thread, so the deadline kills the child. */
export async function querySqlite(
  request: QueryRequest,
  entry: string,
  deadlineMs = 8000,
  signal?: AbortSignal,
): Promise<QueryResult> {
  signal?.throwIfAborted();
  const child = spawn(process.execPath, ["--no-warnings", entry, QUERY_FLAG], {
    stdio: ["pipe", "pipe", "ignore"],
    timeout: deadlineMs,
    killSignal: "SIGKILL",
    ...(signal ? { signal } : {}),
  });
  // An abort also emits "error" on the child; the abort is reported below.
  child.on("error", () => undefined);
  const closed = once(child, "close");
  closed.catch(() => undefined);
  child.stdin.on("error", () => undefined);
  child.stdin.end(JSON.stringify(request));
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > MAX_REPLY_BYTES) {
      child.kill("SIGKILL");
      throw new Error("Query result is too large");
    }
    if (signal?.aborted) throw new Error("Query cancelled");
    chunks.push(chunk);
  }
  const [, killed] = await closed.catch((error: unknown) => {
    throw signal?.aborted ? new Error("Query cancelled") : error;
  });
  if (signal?.aborted) throw new Error("Query cancelled");
  if (killed === "SIGKILL") throw new Error(`Query exceeded ${deadlineMs} ms and was stopped`);
  const reply: { ok?: QueryResult; error?: string } = JSON.parse(
    Buffer.concat(chunks).toString() || "{}",
  );
  if (reply.ok === undefined) throw new Error(reply.error ?? "Query failed");
  return reply.ok;
}

/** Child entry: answers one request from stdin on stdout. Returns whether this process is a query child. */
export function serveQuery(): boolean {
  if (process.argv[2] !== QUERY_FLAG) return false;
  void (async () => {
    let reply: { ok: QueryResult } | { error: string };
    try {
      let input = "";
      for await (const chunk of process.stdin) input += String(chunk);
      reply = { ok: await runQuery(JSON.parse(input)) };
    } catch (error) {
      reply = { error: error instanceof Error ? error.message : String(error) };
    }
    process.stdout.write(JSON.stringify(reply), () => process.exit(0));
  })();
  return true;
}

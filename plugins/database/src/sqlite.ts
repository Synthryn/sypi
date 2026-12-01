import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { DbError } from "./config.ts";
import {
  findTable,
  plain,
  type ColumnInfo,
  type Context,
  type Detail,
  type Engine,
  type Page,
  type TableInfo,
  type Window,
} from "./engine.ts";
import { baseEnv, run } from "./run.ts";

/**
 * Runs in a child Node so a slow statement can be stopped (the SQLite binding is synchronous).
 * Reads a JSON request on stdin, writes one JSON line: {columns, rows, more, changes} or {error}.
 */
const CHILD = `
const { DatabaseSync } = require("node:sqlite");
let input = "";
process.stdin.on("data", (piece) => (input += piece)).on("end", () => {
  const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
  const cell = (value) =>
    value === null ? null : value instanceof Uint8Array ? "<blob " + value.length + " bytes>" : String(value);
  try {
    const request = JSON.parse(input);
    const db = new DatabaseSync(request.path, { readOnly: request.readOnly });
    db.exec("PRAGMA trusted_schema = OFF");
    const statement = db.prepare(request.sql);
    statement.setReturnArrays(true);
    statement.setReadBigInts(true);
    const columns = statement.columns().map((column) => column.name);
    if (columns.length === 0) return out({ columns, rows: [], more: false, changes: Number(statement.run().changes) });
    const rows = [];
    let seen = 0;
    let more = false;
    for (const row of statement.iterate()) {
      if (seen++ < request.offset) continue;
      if (rows.length >= request.limit) { more = true; break; }
      rows.push(row.map(cell));
    }
    out({ columns, rows, more, changes: null });
  } catch (error) {
    out({ error: String(error && error.message || error) });
  }
});
`;

interface Reply {
  readonly columns?: string[] | undefined;
  readonly rows?: (string | null)[][] | undefined;
  readonly more?: boolean | undefined;
  readonly changes?: number | null | undefined;
  readonly error?: string | undefined;
}

/** The child's answer line with each field checked; a malformed line throws. */
function parseReply(line: string): Reply {
  const raw: unknown = JSON.parse(line);
  if (typeof raw !== "object" || raw === null) throw new Error("Reply is not an object");
  const columns: unknown = Reflect.get(raw, "columns");
  const rows: unknown = Reflect.get(raw, "rows");
  const more: unknown = Reflect.get(raw, "more");
  const changes: unknown = Reflect.get(raw, "changes");
  const error: unknown = Reflect.get(raw, "error");
  return {
    columns:
      Array.isArray(columns) && columns.every((name) => typeof name === "string")
        ? columns
        : undefined,
    rows:
      Array.isArray(rows) &&
      rows.every(
        (row) =>
          Array.isArray(row) && row.every((cell) => cell === null || typeof cell === "string"),
      )
        ? rows
        : undefined,
    more: typeof more === "boolean" ? more : undefined,
    changes: typeof changes === "number" || changes === null ? changes : undefined,
    error: typeof error === "string" ? error : undefined,
  };
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function sqlite(context: Context): Engine {
  const { connection, config } = context;
  const file = resolve(context.workspace, connection.path.replace(/^~(?=\/)/u, homedir()));

  async function ask(
    sql: string,
    readOnly: boolean,
    offset: number,
    limit: number,
    signal: AbortSignal | undefined,
  ): Promise<Page> {
    if (!existsSync(file))
      throw new DbError(`The SQLite file ${file} does not exist; nothing is created.`);
    const ran = await run([process.execPath, "--no-warnings", "-e", CHILD], {
      env: baseEnv(),
      stdin: JSON.stringify({ path: file, readOnly, sql, offset, limit }),
      timeoutMs: config.timeoutSeconds * 1000,
      maxBytes: config.maxOutputBytes,
      signal,
      name: "sqlite",
      writes: !readOnly,
    });
    const line = ran.stdout.trim().split("\n").at(-1) ?? "";
    let reply: Reply;
    try {
      reply = parseReply(line);
    } catch {
      throw new DbError(
        ran.truncated
          ? `The result is larger than maxOutputBytes (${config.maxOutputBytes}); select fewer columns or rows.`
          : `SQLite failed: ${ran.stderr.trim().slice(0, 300) || "no answer"}`,
        readOnly ? "none" : "unknown",
      );
    }
    if (reply.error !== undefined) throw new DbError(reply.error);
    return {
      columns: reply.columns ?? [],
      rows: reply.rows ?? [],
      more: reply.more === true,
      affected: reply.changes ?? undefined,
      note: "",
    };
  }
  const internal = async (sql: string, signal?: AbortSignal) =>
    plain((await ask(sql, true, 0, 5000, signal)).rows);

  async function columnsOf(name: string, signal?: AbortSignal): Promise<ColumnInfo[]> {
    const info = await internal(`PRAGMA table_xinfo(${quote(name)})`, signal);
    // cid, name, type, notnull, dflt_value, pk, hidden
    return info
      .filter((row) => row[6] === "0" || row[6] === "2" || row[6] === "3")
      .map((row) => ({
        name: row[1] ?? "",
        type: row[2] || "",
        nullable: row[3] !== "1",
        default: row[4] ?? "",
        key: row[5] !== "0" ? "PK" : "",
      }));
  }
  async function tables(signal?: AbortSignal): Promise<TableInfo[]> {
    const listed = await internal(
      "SELECT name, type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      signal,
    );
    const out: TableInfo[] = [];
    for (const [name = "", kind = ""] of listed)
      out.push({ name, kind, rows: undefined, columns: await columnsOf(name, signal) });
    return out;
  }

  return {
    read: (sql: string, window: Window) =>
      ask(sql, true, window.offset, window.limit, window.signal),
    write: (sql, signal) => ask(sql, false, 0, 200, signal),
    tables,
    async detail(table, signal): Promise<Detail> {
      const found = findTable(await tables(signal), table);
      if (!found) throw new DbError(`No table or view "${table}".`);
      const extras: [string, string][] = [];
      const indexes = await internal(`PRAGMA index_list(${quote(found.name)})`, signal);
      for (const row of indexes) {
        const index = row[1] ?? "";
        const parts = await internal(`PRAGMA index_info(${quote(index)})`, signal);
        const origin = row[3] === "pk" ? "primary key" : row[3] === "u" ? "unique constraint" : "";
        extras.push([
          `index ${index}`,
          `${row[2] === "1" ? "UNIQUE " : ""}(${parts.map((part) => part[2]).join(", ")})${origin === "" ? "" : ` · ${origin}`}`,
        ]);
      }
      const keys = await internal(`PRAGMA foreign_key_list(${quote(found.name)})`, signal);
      for (const row of keys)
        extras.push([
          `foreign key ${row[3]}`,
          `→ ${row[2]}(${row[4] ?? ""}) · on delete ${row[6]}`,
        ]);
      return { columns: found.columns, extras };
    },
  };
}

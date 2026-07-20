/**
 * jardopi-plumber — query a huge JSON/CSV/tool-response as SQL, get back only
 * the rows you asked for (T-261).
 *
 * The problem: an API response Jarod works with is 20k lines of heavily nested
 * JSON. Dumping it into context to read three fields is a token bonfire. This
 * tool ingests the blob ONCE into an in-memory relational view cached under
 * `~/.pi` (L3, never the repo, never context), then runs a small deterministic
 * SQL subset over it and returns the compact result set. The source never
 * enters context — only the queried rows do. That is the entire saving.
 *
 * ONE tool (L2), behaviors behind `op:`:
 *   load   — ingest a file (token-optimal: the blob stays on disk) or inline
 *            `data`, JSON or CSV, and make it the current table.
 *   schema — list the current table's columns + row count, so the model knows
 *            what to query without ever seeing the data.
 *   query  — run a SELECT and return only the matching rows.
 *
 * Dependency-free (L7): the parser and engine are hand-rolled; there is no
 * sql.js/duckdb/sqlite. Zero LLM in the query path — pure, deterministic,
 * bounded (see LIMITS) for the 8GB Mac Mini ceiling.
 */
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ingest } from "./ingest.ts";
import type { Format } from "./ingest.ts";
import { runQuery } from "./engine.ts";
import { parseQuery } from "./sql.ts";
import { readCurrent, writeCurrent } from "./store.ts";
import type { Table } from "./types.ts";
import { LIMITS, PlumberError } from "./types.ts";

type ToolResult = {
  content: { type: "text"; text: string }[];
  details: unknown;
  isError?: boolean;
};

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], details: undefined };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** Read a source blob, refusing anything past the input ceiling before load. */
function readSource(params: { path?: string; data?: string }): { text: string; source: string } {
  const path = params.path?.trim();
  const hasData = params.data !== undefined;
  if (path !== undefined && path !== "" && hasData) {
    throw new PlumberError("pass either `path` or `data`, not both");
  }
  if (path !== undefined && path !== "") {
    let stat;
    try {
      stat = statSync(path);
    } catch (error) {
      throw new PlumberError(
        `could not read ${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!stat.isFile()) throw new PlumberError(`${path} is not a file`);
    if (stat.size > LIMITS.maxInputBytes) {
      throw new PlumberError(
        `${path} is ${stat.size} bytes, over the ${LIMITS.maxInputBytes}-byte cap`,
      );
    }
    return { text: readFileSync(path, "utf8"), source: path };
  }
  if (hasData && params.data !== undefined) {
    const bytes = Buffer.byteLength(params.data, "utf8");
    if (bytes > LIMITS.maxInputBytes) {
      throw new PlumberError(
        `inline data is ${bytes} bytes, over the ${LIMITS.maxInputBytes}-byte cap`,
      );
    }
    return { text: params.data, source: "<inline>" };
  }
  throw new PlumberError("op:'load' needs `path` or `data`");
}

function requireCurrent(): Table {
  const table = readCurrent();
  if (table === undefined) throw new PlumberError("no table loaded — run op:'load' first");
  return table;
}

function schemaView(table: Table): unknown {
  return {
    name: table.name,
    source: table.source,
    rootPath: table.rootPath,
    rowCount: table.rows.length,
    columns: table.columns,
  };
}

/** Register the plumber tool. */
export function registerPlumber(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "plumber",
    label: "data plumber",
    description:
      "Query a huge JSON/CSV blob or captured tool response as SQL and get back only the rows you " +
      "want, instead of loading 20k nested lines into context. op:'load' a source by `path` (the " +
      "token-optimal way: a large file stays on disk and never enters context) or inline `data`; " +
      "JSON or CSV (format auto-detected). For nested JSON, pass `rootPath` (dotted, e.g. " +
      "'data.items') to point at the array to tabularize, or let it auto-detect the largest array. " +
      "Nested objects flatten to dotted columns (user.name); arrays become JSON text cells. Then " +
      "op:'schema' to see columns + row count, and op:'query' with a `sql` SELECT. Supported SQL: " +
      "SELECT cols|*, WHERE (=, !=, <, <=, >, >=, LIKE, IN, IS NULL, AND/OR/NOT, parens), GROUP BY, " +
      "aggregates COUNT/SUM/AVG/MIN/MAX, ORDER BY, LIMIT/OFFSET. Single table; no JOIN/subquery.",
    parameters: Type.Object({
      op: Type.Union([Type.Literal("load"), Type.Literal("schema"), Type.Literal("query")], {
        description: "load a source, inspect its schema, or run a SQL query.",
      }),
      path: Type.Optional(
        Type.String({
          description:
            "op:'load' — file path to the JSON/CSV source (preferred; stays out of context).",
        }),
      ),
      data: Type.Optional(
        Type.String({
          description:
            "op:'load' — inline source text (only small/medium blobs; this DOES enter context).",
        }),
      ),
      format: Type.Optional(
        Type.Union([Type.Literal("json"), Type.Literal("csv"), Type.Literal("auto")], {
          description: "op:'load' — source format (default auto: sniffs JSON vs CSV).",
        }),
      ),
      rootPath: Type.Optional(
        Type.String({
          description:
            "op:'load' — dotted path to the array/object to tabularize, e.g. 'data.items'.",
        }),
      ),
      name: Type.Optional(
        Type.String({
          description: "op:'load' — a display name for the table (default from filename).",
        }),
      ),
      sql: Type.Optional(
        Type.String({
          description: "op:'query' — the SELECT statement to run against the current table.",
        }),
      ),
    }),
    execute(_toolCallId, params, _signal, _onUpdate, _ctx): Promise<ToolResult> {
      try {
        if (params.op === "load") {
          const { text, source } = readSource(params);
          const name = params.name ?? (source === "<inline>" ? undefined : basename(source));
          const table = ingest(text, {
            format: (params.format ?? "auto") as Format,
            source,
            ...(params.rootPath !== undefined ? { rootPath: params.rootPath } : {}),
            ...(name !== undefined ? { name } : {}),
          });
          writeCurrent(table);
          return Promise.resolve(ok({ loaded: true, ...(schemaView(table) as object) }));
        }

        if (params.op === "schema") {
          return Promise.resolve(ok(schemaView(requireCurrent())));
        }

        // op === "query"
        const sql = params.sql?.trim();
        if (sql === undefined || sql === "") return Promise.resolve(fail("op:'query' needs `sql`"));
        const table = requireCurrent();
        const result = runQuery(table, parseQuery(sql));
        return Promise.resolve(
          ok({
            table: table.name,
            matched: result.matched,
            returned: result.rows.length,
            truncated: result.truncated,
            rows: result.rows,
          }),
        );
      } catch (error) {
        if (error instanceof PlumberError) return Promise.resolve(fail(error.message));
        return Promise.resolve(
          fail(`plumber: ${error instanceof Error ? error.message : String(error)}`),
        );
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerPlumber(pi);
}

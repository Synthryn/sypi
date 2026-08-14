/**
 * sypi-plumber: query a large JSON/CSV/tool response as SQL and return rows.
 *
 * Ingests a blob once into a normalized relational view under `~/.sypi`. The
 * source does not enter the repository or context. It runs a small deterministic
 * SQL subset and returns a compact result set. Each op re-reads and revalidates
 * the file. The saved resource is context, not I/O. One tool exposes behavior by
 * `op:`.
 * Dependency-free: the parser and engine are hand-rolled, bounded (see
 * LIMITS) for an 8GB RAM ceiling.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { Type } from "typebox";
import {
  type ExtensionAPI,
  genericToolCard,
  strArg,
  toolCardRenderers,
} from "@synthryn/sypi-coding-agent/extension-api";
import { ingest, type Format } from "./ingest.ts";

import { runQuery } from "./engine.ts";
import { parseQuery } from "./sql.ts";
import { readCurrentState, writeCurrent } from "./store.ts";
import { type Table, LIMITS, PlumberError } from "./types.ts";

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

function readSource(
  cwd: string,
  params: { path?: string; data?: string },
): { text: string; source: string } {
  const path = params.path?.trim();
  if (path !== undefined && path !== "" && params.data !== undefined) {
    throw new PlumberError("pass either `path` or `data`, not both");
  }
  if (path !== undefined && path !== "") {
    let canonical: string;
    let stat;
    try {
      const root = realpathSync(cwd);
      canonical = realpathSync(resolve(cwd, path));
      const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
      if (canonical !== root && !canonical.startsWith(prefix))
        throw new PlumberError("source file must stay inside the current project");
      stat = statSync(canonical);
    } catch (error) {
      if (error instanceof PlumberError) throw error;
      throw new PlumberError("could not read project source file");
    }
    if (!stat.isFile()) throw new PlumberError("source path is not a file");
    if (stat.size > LIMITS.maxInputBytes) {
      throw new PlumberError(
        `source exceeds the ${LIMITS.maxInputBytes}-byte cap`,
      );
    }
    return { text: readFileSync(canonical, "utf8"), source: canonical };
  }
  if (params.data !== undefined) {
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

function requireCurrent(cwd: string): Table {
  const state = readCurrentState(cwd);
  if (state.kind === "absent") throw new PlumberError("no table loaded — run op:'load' first");
  if (state.kind === "corrupt")
    throw new PlumberError("saved table state is corrupt — run op:'load' to replace it");
  return state.table;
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

export function registerPlumber(api: ExtensionAPI): void {
  api.registerTool({
    ...toolCardRenderers("plumber", genericToolCard({ target: (a) => strArg(a, "op") ?? "" })),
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
    execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ToolResult> {
      try {
        if (params.op === "load") {
          const { text, source } = readSource(ctx.cwd, params);
          const name = params.name ?? (source === "<inline>" ? undefined : basename(source));
          const table = ingest(text, {
            format: (params.format ?? "auto") as Format,
            source,
            ...(params.rootPath !== undefined ? { rootPath: params.rootPath } : {}),
            ...(name !== undefined ? { name } : {}),
          });
          writeCurrent(ctx.cwd, table);
          return Promise.resolve(ok({ loaded: true, ...(schemaView(table) as object) }));
        }

        if (params.op === "schema") {
          return Promise.resolve(ok(schemaView(requireCurrent(ctx.cwd))));
        }

        const sql = params.sql?.trim();
        if (sql === undefined || sql === "") return Promise.resolve(fail("op:'query' needs `sql`"));
        const table = requireCurrent(ctx.cwd);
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

export default function (api: ExtensionAPI): void {
  registerPlumber(api);
}

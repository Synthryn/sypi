import { DbError, type Kind } from "./config.ts";

/**
 * What a statement is, from its text alone: one statement, and what its first word says it does.
 * Strings, quoted names and comments are blanked first, so words inside them never count.
 * This is the first of two guards for db.query; the second is the database's own read-only mode,
 * which is what actually stops a write (see the engines).
 */
export interface Statement {
  readonly sql: string;
  /** Code with strings, quoted names and comments blanked, lower case. */
  readonly code: string;
  readonly keyword: string;
}

const READS = new Set([
  "select",
  "with",
  "values",
  "show",
  "explain",
  "describe",
  "desc",
  "table",
  "pragma",
]);
const SQLITE_PRAGMAS = new Set([
  "table_info",
  "table_xinfo",
  "table_list",
  "index_list",
  "index_info",
  "index_xinfo",
  "foreign_key_list",
  "foreign_keys",
  "database_list",
  "collation_list",
  "compile_options",
  "function_list",
  "module_list",
  "pragma_list",
  "schema_version",
  "user_version",
  "page_count",
  "page_size",
  "freelist_count",
  "encoding",
  "integrity_check",
  "quick_check",
  "data_version",
]);
const WRITES = /\b(insert|update|delete|merge)\b/u;
/** Server-side functions that change things outside a transaction; the read-only mode does not cover them. */
const SIDE_EFFECTS =
  /\b(pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_switch_wal|pg_promote|pg_create_restore_point|set_config|dblink_exec|dblink_connect|lo_import|lo_export|lo_unlink|pg_file_write|pg_file_unlink|pg_advisory_lock|load_file|sys_exec|sys_eval)\b/u;

const blank = (length: number) => " ".repeat(length);

/** Blanks strings, quoted names and comments; throws on text that cannot be one plain statement. */
function scan(sql: string, kind: Kind): string {
  let out = "";
  let at = 0;
  const end = sql.length;
  const until = (close: string, escapes: boolean): number => {
    let i = at + 1;
    while (i < end) {
      if (escapes && sql[i] === "\\") i += 2;
      else if (sql.startsWith(close, i)) {
        if (sql.startsWith(close + close, i) && close.length === 1) i += 2;
        else return i + close.length;
      } else i++;
    }
    throw new DbError("The statement has an unterminated string, name or comment.");
  };
  while (at < end) {
    const c = sql[at] as string;
    const next = sql[at + 1];
    let stop = at + 1;
    if (c === "'") {
      const escaped =
        kind === "mysql" ||
        (kind === "postgres" &&
          /[eE]$/u.test(sql.slice(Math.max(0, at - 1), at)) &&
          !/\w/u.test(sql[at - 2] ?? " "));
      stop = until("'", escaped);
      out += blank(stop - at);
    } else if (c === '"') {
      stop = until('"', kind === "mysql");
      out += blank(stop - at);
    } else if (c === "`" && kind !== "postgres") {
      stop = until("`", false);
      out += blank(stop - at);
    } else if (c === "[" && kind === "sqlite") {
      const close = sql.indexOf("]", at);
      if (close < 0) throw new DbError("The statement has an unterminated [name].");
      stop = close + 1;
      out += blank(stop - at);
    } else if (c === "-" && next === "-" && (kind !== "mysql" || (sql[at + 2] ?? " ") <= " ")) {
      const eol = sql.indexOf("\n", at);
      stop = eol < 0 ? end : eol;
      out += blank(stop - at);
    } else if (c === "#" && kind === "mysql") {
      const eol = sql.indexOf("\n", at);
      stop = eol < 0 ? end : eol;
      out += blank(stop - at);
    } else if (c === "/" && next === "*") {
      // MySQL runs /*! ... */ as code and Postgres nests comments; neither can be blanked safely.
      if (kind === "mysql" && /[!M]/u.test(sql[at + 2] ?? ""))
        throw new DbError("MySQL executable comments (/*! ... */) are not allowed.");
      let depth = 1;
      let i = at + 2;
      while (i < end && depth > 0) {
        if (sql.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else if (kind === "postgres" && sql.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else i++;
      }
      if (depth > 0) throw new DbError("The statement has an unterminated comment.");
      stop = i;
      out += blank(stop - at);
    } else if (
      c === "$" &&
      kind === "postgres" &&
      /^\$([A-Za-z_]\w*)?\$/u.test(sql.slice(at, at + 130))
    ) {
      const tag = /^\$([A-Za-z_]\w*)?\$/u.exec(sql.slice(at, at + 130))?.[0] as string;
      const close = sql.indexOf(tag, at + tag.length);
      if (close < 0) throw new DbError("The statement has an unterminated $$ string.");
      stop = close + tag.length;
      out += blank(stop - at);
    } else if (c === "\\") {
      throw new DbError(
        "A backslash outside a string is not allowed (client commands such as \\! are refused).",
      );
    } else out += c;
    at = stop;
  }
  return out.toLowerCase();
}

/** Parses `sql` as exactly one statement (a trailing `;` is fine). */
export function single(sql: string, kind: Kind): Statement {
  if (sql.includes("\0")) throw new DbError("The statement contains a NUL character.");
  const code = scan(sql, kind);
  const semicolon = code.indexOf(";");
  if (
    semicolon >= 0 &&
    code
      .slice(semicolon + 1)
      .replaceAll(";", "")
      .trim() !== ""
  )
    throw new DbError("One statement per call: remove the text after the semicolon.");
  const body = (semicolon >= 0 ? code.slice(0, semicolon) : code).trim();
  const keyword = /^[a-z]+/u.exec(body)?.[0] ?? "";
  if (keyword === "") throw new DbError("The statement is empty.");
  return { sql: (semicolon >= 0 ? sql.slice(0, semicolon) : sql).trim(), code: body, keyword };
}

/** Why `statement` is not a plain read, or undefined when it is one. */
export function notRead(statement: Statement, kind: Kind): string | undefined {
  let { keyword, code } = statement;
  if (!READS.has(keyword)) return `${keyword.toUpperCase()} is not a read statement`;
  if (keyword === "explain") {
    const rest = code
      .replace(/^explain\s*/u, "")
      .replace(/^\([^)]*\)\s*/u, "")
      .replace(/^((analyze|analyse|verbose|extended|partitions|format\s*=\s*\w+)\s+)+/u, "")
      .trim();
    keyword = /^[a-z]+/u.exec(rest)?.[0] ?? "";
    if (!["select", "with", "values", "table"].includes(keyword))
      return "EXPLAIN is allowed only over a read statement";
    code = rest;
  }
  if (keyword === "pragma") {
    if (kind !== "sqlite") return "PRAGMA is a SQLite statement";
    const name = /^pragma\s+(?:\w+\.)?(\w+)\s*(.*)$/u.exec(code);
    if (!name || !SQLITE_PRAGMAS.has(name[1] as string) || (name[2] ?? "").includes("="))
      return `PRAGMA ${name?.[1] ?? ""} is not one of the read-only pragmas (${[...SQLITE_PRAGMAS].slice(0, 6).join(", ")}, …)`;
  }
  if (keyword === "with" && WRITES.test(code))
    return "a WITH statement mentions a write (INSERT, UPDATE, DELETE or MERGE)";
  if (kind !== "sqlite" && keyword !== "show" && /\binto\b/u.test(code))
    return "SELECT … INTO is a write";
  if (kind === "mysql" && /\b(outfile|dumpfile)\b/u.test(code))
    return "writing to a file is not a read";
  if (SIDE_EFFECTS.test(code)) return "it calls a function that changes the server";
  return undefined;
}

/** The statement for db.query: one read statement, or a refusal that tells the model what to do. */
export function readStatement(sql: string, kind: Kind): Statement {
  const statement = single(sql, kind);
  const why = notRead(statement, kind);
  if (why !== undefined)
    throw new DbError(
      `db.query runs read statements only (SELECT, WITH, VALUES, SHOW, EXPLAIN, DESCRIBE): ${why}. Use db.execute for a change; the user is asked first.`,
    );
  return statement;
}

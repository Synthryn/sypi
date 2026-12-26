import { DbError, type Kind } from "./config.ts";

interface Statement {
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
/** Server-side functions that change things; the read-only mode does not cover them all. */
const SIDE_EFFECTS = new RegExp(
  `\\b(${[
    // Sessions and the server.
    "pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_promote",
    "set_config|pg_notify|pg_log_backend_memory_contexts|pg_export_snapshot",
    // WAL, backups and recovery.
    "pg_switch_wal|pg_create_restore_point|pg_backup_start|pg_backup_stop",
    "pg_wal_replay_pause|pg_wal_replay_resume|pg_log_standby_snapshot|pg_logical_emit_message",
    // Replication: reading a logical slot with get_changes consumes it.
    "pg_create_\\w*replication_slot|pg_copy_\\w*replication_slot|pg_drop_replication_slot",
    "pg_replication_slot_advance|pg_sync_replication_slots|pg_logical_slot_get_\\w+",
    "pg_replication_origin_(?:create|drop|advance|session_setup|session_reset|xact_setup|xact_reset)",
    // Statistics, maintenance, sequences and locks.
    "pg_stat_reset\\w*|pg_stat_statements_reset|brin_summarize\\w*|brin_desummarize_range",
    "gin_clean_pending_list|pg_import_system_collations|pg_extension_config_dump",
    "pg_stop_making_pinned_objects|pg_nextoid|binary_upgrade_\\w+|nextval|setval",
    "pg_(?:try_)?advisory_\\w+|get_lock",
    // Large objects, files, other servers and queries given as text.
    "lo_creat|lo_create|lo_from_bytea|lo_put|lo_truncate(?:64)?|lowrite|lo_import|lo_export|lo_unlink",
    "pg_read_file|pg_read_binary_file|pg_ls_\\w+|pg_stat_file|pg_file_\\w+|load_file",
    "dblink\\w*|query_to_xml\\w*|ts_stat|ts_rewrite|sys_exec|sys_eval",
  ].join("|")})\\b`,
  "u",
);

const blank = (length: number) => " ".repeat(length);
/** Marks a quoted name until the scan is done: only then are the comments after it blanked, so `"f"/**\/(` reads as a call. */
const [OPEN, CLOSE] = ["\uE000", "\uE001"];
const marked = (sql: string, at: number, stop: number) =>
  `${OPEN}${sql.slice(at + 1, stop - 1).replaceAll(/\W/g, "_")}${CLOSE}`;
/** A quoted name right before `(` is a call: keep its letters, so quoting does not hide a listed function. Lengths stay equal. */
const resolveNames = (code: string) =>
  code.replaceAll(/\uE000([^\uE001]*)\uE001(?=(\s*\()?)/gu, (_all, name: string, call?: string) =>
    call === undefined ? blank(name.length + 2) : ` ${name} `,
  );

// First of two guards for db.query; the database's read-only mode is what actually stops a write.
// Strings, quoted names and comments are blanked so words inside them never count.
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
  if (sql.includes(OPEN) || sql.includes(CLOSE))
    throw new DbError("The statement contains a reserved character.");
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
      if (kind === "postgres" && /u&$/iu.test(sql.slice(Math.max(0, at - 2), at)))
        throw new DbError('A U&"..." name is not allowed: it can spell any function name.');
      stop = until('"', kind === "mysql");
      out += marked(sql, at, stop);
    } else if (c === "`" && kind !== "postgres") {
      stop = until("`", false);
      out += marked(sql, at, stop);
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
  return resolveNames(out).toLowerCase();
}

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

export function readStatement(sql: string, kind: Kind): Statement {
  const statement = single(sql, kind);
  const why = notRead(statement, kind);
  if (why !== undefined)
    throw new DbError(
      `db.query runs read statements only (SELECT, WITH, VALUES, SHOW, EXPLAIN, DESCRIBE): ${why}. Use db.execute for a change; the user is asked first.`,
    );
  return statement;
}

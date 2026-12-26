import { DbError } from "./config.ts";
import { parseCsv } from "./csv.ts";
import {
  findTable,
  pageOf,
  plain,
  type ColumnInfo,
  type Context,
  type Detail,
  type Engine,
  type Page,
  type TableInfo,
  type Window,
} from "./engine.ts";
import { baseEnv, password, run } from "./run.ts";

/** Marks a NULL in psql's CSV, which prints an empty string and NULL alike unless told. */
const NULL_MARK = "\u0001NULL\u0001";
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;
const identifier = (text: string) => `"${text.replaceAll('"', '""')}"`;

/** `rolsuper` as read on the first use of each server, database and user. */
const superusers = new Map<string, boolean>();

export function postgres(context: Context): Engine {
  const { connection, config } = context;
  const argv = (statements: readonly string[], quiet: boolean) => [
    config.psql,
    "-X",
    "--no-password",
    "--csv",
    `--pset=null=${NULL_MARK}`,
    "-v",
    "ON_ERROR_STOP=1",
    ...(quiet ? ["-q"] : []),
    ...(connection.host === "" ? [] : [`--host=${connection.host}`]),
    ...(connection.port === undefined ? [] : [`--port=${connection.port}`]),
    ...(connection.user === "" ? [] : [`--username=${connection.user}`]),
    ...(connection.database === "" ? [] : [`--dbname=${connection.database}`]),
    // Each -c is sent on its own, in the same session; the statement is never read from a script, so no psql meta-command can ride in it.
    ...statements.flatMap((statement) => ["-c", statement]),
  ];
  const env = (readOnly: boolean): NodeJS.ProcessEnv => {
    const secret = password(connection, context.secret);
    return {
      ...baseEnv(),
      PGCONNECT_TIMEOUT: "10",
      PGAPPNAME: "sypi-database",
      PGOPTIONS: `-c statement_timeout=${config.timeoutSeconds * 1000}${readOnly ? " -c default_transaction_read_only=on" : ""}`,
      ...(secret === "" ? {} : { PGPASSWORD: secret }),
      ...(connection.ssl === "default" ? {} : { PGSSLMODE: connection.ssl }),
    };
  };
  async function exec(
    statements: readonly string[],
    readOnly: boolean,
    signal: AbortSignal | undefined,
    quiet = true,
  ) {
    const ran = await run(argv(statements, quiet), {
      env: env(readOnly),
      timeoutMs: config.timeoutSeconds * 1000 + 5000,
      maxBytes: config.maxOutputBytes,
      signal,
      name: "psql",
      writes: !readOnly,
    });
    if (ran.code !== 0 && !ran.truncated)
      throw new DbError(
        ran.stderr
          .trim()
          .replace(/^psql: error: /u, "")
          .slice(0, 600) || `psql exited with code ${ran.code}`,
      );
    return ran;
  }
  async function read(sql: string, window: Window): Promise<Page> {
    const ran = await exec(["BEGIN READ ONLY", sql, "ROLLBACK"], true, window.signal);
    return pageOf(parseCsv(ran.stdout, NULL_MARK), ran.truncated, window, config.maxOutputBytes);
  }
  const lookup = async (sql: string, signal?: AbortSignal) =>
    plain((await read(sql, { offset: 0, limit: 5000, signal })).rows);

  async function superuser(signal?: AbortSignal) {
    const key = JSON.stringify([config.psql, connection]);
    let known = superusers.get(key);
    if (known === undefined) {
      const rows = await lookup(
        "SELECT rolsuper FROM pg_roles WHERE rolname = current_user",
        signal,
      );
      known = rows[0]?.[0] === "t";
      superusers.set(key, known);
    }
    return known;
  }

  async function tables(signal?: AbortSignal): Promise<TableInfo[]> {
    const listed = await lookup(
      `SELECT n.nspname, c.relname,
              CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'p' THEN 'partitioned table' ELSE 'foreign table' END,
              c.reltuples::bigint, c.oid::bigint
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','v','m','p','f') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_toast'
        ORDER BY 1, 2`,
      signal,
    );
    const columns = await lookup(
      `SELECT a.attrelid::bigint, a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull,
              coalesce(pg_get_expr(d.adbin, d.adrelid), ''),
              CASE WHEN EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)) THEN 'PK' ELSE '' END
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r','v','m','p','f')
          AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_toast'
        ORDER BY a.attrelid, a.attnum`,
      signal,
    );
    const byTable = new Map<string, ColumnInfo[]>();
    for (const [
      oid = "",
      name = "",
      type = "",
      nullable = "",
      fallback = "",
      key = "",
    ] of columns) {
      const list = byTable.get(oid) ?? [];
      list.push({ name, type, nullable: nullable === "t", default: fallback, key });
      byTable.set(oid, list);
    }
    return listed.map(([schema = "", name = "", kind = "", rows = "", oid = ""]) => ({
      name: schema === "public" ? name : `${schema}.${name}`,
      kind,
      rows: Number(rows) < 0 ? undefined : Number(rows),
      columns: byTable.get(oid) ?? [],
    }));
  }

  return {
    superuser,
    read,
    async write(sql, signal) {
      const ran = await exec([sql], false, signal, false);
      const tag = /^(?:INSERT \d+|UPDATE|DELETE|MERGE|COPY|MOVE|FETCH|SELECT) (\d+)$/mu.exec(
        ran.stdout,
      )?.[1];
      const body = ran.stdout.replace(/^[A-Z][A-Z ]+(?: \d+)*$/gmu, "").trim();
      const page =
        body === ""
          ? undefined
          : pageOf(
              parseCsv(body, NULL_MARK),
              ran.truncated,
              { offset: 0, limit: 200, signal },
              config.maxOutputBytes,
            );
      return {
        columns: page?.columns ?? [],
        rows: page?.rows ?? [],
        more: page?.more ?? false,
        affected: tag === undefined ? undefined : Number(tag),
        note:
          page?.note ||
          (tag === undefined ? (ran.stdout.trim().split("\n").at(-1)?.slice(0, 120) ?? "") : ""),
      };
    },
    tables,
    async detail(table, signal): Promise<Detail> {
      const found = findTable(await tables(signal), table);
      if (!found) throw new DbError(`No table or view "${table}".`);
      const [schema, bare] = found.name.includes(".")
        ? found.name.split(".")
        : ["public", found.name];
      const reg = `${literal(`${identifier(schema ?? "public")}.${identifier(bare ?? found.name)}`)}::regclass`;
      const extras: [string, string][] = [];
      const indexes = await lookup(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = ${literal(schema ?? "public")} AND tablename = ${literal(bare ?? "")} ORDER BY 1`,
        signal,
      );
      for (const [name = "", definition = ""] of indexes)
        extras.push([
          `index ${name}`,
          definition.replace(/^CREATE (UNIQUE )?INDEX \S+ ON \S+ USING (\w+) /u, "$1$2 ").trim(),
        ]);
      const constraints = await lookup(
        `SELECT conname, CASE contype WHEN 'f' THEN 'foreign key' WHEN 'c' THEN 'check' WHEN 'u' THEN 'unique' WHEN 'p' THEN 'primary key' ELSE contype::text END, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = ${reg} ORDER BY 1`,
        signal,
      );
      for (const [name = "", type = "", definition = ""] of constraints)
        extras.push([`${type} ${name}`, definition]);
      return { columns: found.columns, extras };
    },
  };
}

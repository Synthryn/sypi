import { DbError } from "./config.ts";
import { parseTsv } from "./csv.ts";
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
import { baseEnv, password, run } from "./run.ts";

const literal = (text: string) => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;

export function mysql(context: Context): Engine {
  const { connection, config } = context;
  const argv = (sql: string, readOnly: boolean) => [
    config.mysql,
    "--batch",
    "--default-character-set=utf8mb4",
    "--connect-timeout=10",
    "--local-infile=0",
    ...(connection.host === "" ? [] : [`--host=${connection.host}`, "--protocol=tcp"]),
    ...(connection.port === undefined ? [] : [`--port=${connection.port}`]),
    ...(connection.user === "" ? [] : [`--user=${connection.user}`]),
    ...(connection.database === "" ? [] : [`--database=${connection.database}`]),
    ...(connection.ssl === "require"
      ? ["--ssl-mode=REQUIRED"]
      : connection.ssl === "disable"
        ? ["--ssl-mode=DISABLED"]
        : []),
    // The session itself refuses writes, whatever the statement says.
    ...(readOnly ? ["--init-command=SET SESSION TRANSACTION READ ONLY"] : []),
    "-e",
    sql,
  ];
  async function exec(sql: string, readOnly: boolean, signal: AbortSignal | undefined) {
    const secret = password(connection, context.secret);
    const ran = await run(argv(sql, readOnly), {
      env: { ...baseEnv(), ...(secret === "" ? {} : { MYSQL_PWD: secret }) },
      timeoutMs: config.timeoutSeconds * 1000,
      maxBytes: config.maxOutputBytes,
      signal,
      name: "mysql",
      writes: !readOnly,
    });
    if (ran.code !== 0 && !ran.truncated)
      throw new DbError(
        ran.stderr
          .trim()
          .replace(/^mysql: \[Warning\][^\n]*\n/gmu, "")
          .replace(/^ERROR /u, "")
          .slice(0, 600) || `mysql exited with code ${ran.code}`,
      );
    return ran;
  }
  function pageOf(text: string, truncated: boolean, window: Window): Page {
    const [head = [], ...body] = parseTsv(text);
    const rows = truncated ? body.slice(0, -1) : body;
    const enough = rows.length > window.offset + window.limit;
    return {
      columns: head.map((name) => name ?? ""),
      rows: rows.slice(window.offset, window.offset + window.limit),
      more: enough || truncated,
      affected: undefined,
      note:
        truncated && !enough ? `Output stopped at maxOutputBytes (${config.maxOutputBytes}).` : "",
    };
  }
  async function read(sql: string, window: Window): Promise<Page> {
    const ran = await exec(sql, true, window.signal);
    return pageOf(ran.stdout, ran.truncated, window);
  }
  const lookup = async (sql: string, signal?: AbortSignal) =>
    plain((await read(sql, { offset: 0, limit: 5000, signal })).rows);

  async function tables(signal?: AbortSignal): Promise<TableInfo[]> {
    const listed = await lookup(
      "SELECT table_name, CASE table_type WHEN 'BASE TABLE' THEN 'table' WHEN 'VIEW' THEN 'view' ELSE lower(table_type) END, table_rows FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
      signal,
    );
    const columns = await lookup(
      "SELECT table_name, column_name, column_type, is_nullable = 'YES', COALESCE(column_default, ''), IF(column_key = 'PRI', 'PK', '') FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position",
      signal,
    );
    const byTable = new Map<string, ColumnInfo[]>();
    for (const [
      table = "",
      name = "",
      type = "",
      nullable = "",
      fallback = "",
      key = "",
    ] of columns) {
      const list = byTable.get(table) ?? [];
      list.push({ name, type, nullable: nullable === "1", default: fallback, key });
      byTable.set(table, list);
    }
    return listed.map(([name = "", kind = "", rows = ""]) => ({
      name,
      kind,
      rows: kind === "table" && rows !== "" ? Number(rows) : undefined,
      columns: byTable.get(name) ?? [],
    }));
  }

  return {
    read,
    async write(sql, signal) {
      // The newline closes a trailing -- comment before the second statement starts.
      const ran = await exec(`${sql}\n;\nSELECT ROW_COUNT() AS affected`, false, signal);
      const lines = ran.stdout.trimEnd().split("\n");
      const count = lines.at(-1) ?? "";
      const counted = lines.at(-2) === "affected" && /^-?\d+$/u.test(count);
      const own = counted ? lines.slice(0, -2).join("\n") : ran.stdout;
      const page =
        own.trim() === ""
          ? undefined
          : pageOf(own, ran.truncated, { offset: 0, limit: 200, signal });
      return {
        columns: page?.columns ?? [],
        rows: page?.rows ?? [],
        more: page?.more ?? false,
        affected: counted && Number(count) >= 0 ? Number(count) : undefined,
        note: page?.note ?? "",
      };
    },
    tables,
    async detail(table, signal): Promise<Detail> {
      const found = findTable(await tables(signal), table);
      if (!found) throw new DbError(`No table or view "${table}".`);
      const where = `table_schema = DATABASE() AND table_name = ${literal(found.name)}`;
      const extras: [string, string][] = [];
      const indexes = await lookup(
        `SELECT index_name, IF(non_unique = 0, 'UNIQUE ', ''), GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', ') FROM information_schema.statistics WHERE ${where} GROUP BY index_name, non_unique ORDER BY index_name`,
        signal,
      );
      for (const [name = "", unique = "", parts = ""] of indexes)
        extras.push([`index ${name}`, `${unique}(${parts})`]);
      const keys = await lookup(
        `SELECT constraint_name, GROUP_CONCAT(column_name ORDER BY ordinal_position SEPARATOR ', '), referenced_table_name, GROUP_CONCAT(referenced_column_name ORDER BY ordinal_position SEPARATOR ', ') FROM information_schema.key_column_usage WHERE ${where} AND referenced_table_name IS NOT NULL GROUP BY constraint_name, referenced_table_name ORDER BY constraint_name`,
        signal,
      );
      for (const [name = "", own = "", target = "", theirs = ""] of keys)
        extras.push([`foreign key ${name}`, `(${own}) → ${target}(${theirs})`]);
      return { columns: found.columns, extras };
    },
  };
}

import { readStatement, single } from "./classify.ts";
import { cells, fit, MAX_META, MAX_ROWS, via, type Card, type Meta, pageCard } from "./card.ts";
import { DbError, pick, PRODUCTION, type Configuration, type Connection } from "./config.ts";
import { findTable, type Engine } from "./engine.ts";
import { open } from "./engines.ts";
import { clip, plural } from "@synthryn/sypi/sdk/host";

type Args = Record<string, unknown>;

function argumentsOf(input: unknown, allowed: readonly string[]): Args {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new DbError("Invalid input");
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) throw new DbError(`Unknown argument ${key}`);
  return input as Args;
}
function text(args: Args, key: string, max: number, required = false): string | undefined {
  const value = args[key];
  if (value === undefined) {
    if (required) throw new DbError(`${key} is required`);
    return undefined;
  }
  if (typeof value !== "string" || value.trim() === "" || value.length > max)
    throw new DbError(`${key} must be non-empty text of at most ${max} characters`);
  return value;
}
function whole(args: Args, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new DbError(`${key} must be a whole number from ${min} to ${max}`);
  return value;
}

export interface Call {
  readonly config: Configuration;
  readonly workspace: string;
  readonly signal: AbortSignal | undefined;
  /** The password the host keeps for a connection that asks for it; undefined when none is stored. */
  readonly secret?: (connection: Connection) => Promise<string | undefined>;
  /** Asks the person in a host dialog; false when they refuse or nobody can answer. */
  readonly confirm?: (title: string, message: string) => Promise<boolean>;
}
const SUPERUSER = "This role is a PostgreSQL superuser: no statement check can contain it.";
const warned = (card: Card, superuser: boolean | undefined): Card =>
  superuser ? { ...card, meta: [...card.meta, { key: "warning", value: SUPERUSER }] } : card;
interface Opened {
  readonly connection: Connection;
  readonly engine: Engine;
}
async function connect(call: Call, args: Args): Promise<Opened> {
  const connection = pick(call.config, text(args, "connection", 40));
  const secret = connection.passwordSecret ? await call.secret?.(connection) : undefined;
  return {
    connection,
    engine: open({
      config: call.config,
      connection,
      workspace: call.workspace,
      ...(secret === undefined ? {} : { secret }),
    }),
  };
}
const SQL_MAX = 8000;

export async function query(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, ["connection", "sql", "limit", "offset"]);
  const { connection, engine } = await connect(call, args);
  const statement = readStatement(text(args, "sql", SQL_MAX, true) as string, connection.kind);
  const limit = whole(args, "limit", 1, MAX_ROWS) ?? call.config.rows;
  const offset = whole(args, "offset", 0, 10_000_000) ?? 0;
  const superuser = await engine.superuser?.(call.signal);
  if (connection.readOnly && superuser)
    throw new DbError(
      `${SUPERUSER} Connection ${connection.id} is read-only in the package settings, so db.query is refused: connect as an ordinary role.`,
    );
  const started = Date.now();
  const page = await engine.read(statement.sql, { offset, limit, signal: call.signal });
  const card = pageCard(page, call.config, connection, offset, Date.now() - started);
  return warned(card, superuser);
}

export async function execute(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, ["connection", "sql"]);
  const { connection, engine } = await connect(call, args);
  if (connection.readOnly)
    throw new DbError(
      `Connection ${connection.id} is read-only in the package settings (readOnly): db.execute is refused.`,
    );
  const statement = single(text(args, "sql", SQL_MAX, true) as string, connection.kind);
  const { id, host, database, path } = connection;
  if (
    [id, host, database, path].some((name) => PRODUCTION.test(name)) &&
    !(await call.confirm?.(
      `Change production database ${id} (${[host, database, path].filter(Boolean).join("/")})?`,
      statement.sql,
    ))
  )
    throw new DbError(
      `Connection ${id} is production and the user did not confirm this change: nothing ran.`,
    );
  const superuser = await engine.superuser?.(call.signal);
  const started = Date.now();
  const page = await engine.write(statement.sql, call.signal);
  const shown = cells(page, call.config);
  const kept = fit(shown.columns, shown.rows, call.config.outputChars);
  const done =
    page.affected === undefined
      ? "The statement ran."
      : `${plural(page.affected, "row")} affected.`;
  const card: Card = {
    type: "result",
    summary: done,
    count: page.affected ?? shown.rows.length,
    truncated: page.more || kept < shown.rows.length,
    columns: shown.columns,
    rows: shown.rows.slice(0, kept),
    meta: [
      via(connection),
      { key: "statement", value: clip(statement.sql.replaceAll(/\s+/gu, " "), 300) },
      { key: "time", value: `${Date.now() - started} ms` },
    ],
    text: page.note,
  };
  return warned(card, superuser);
}

export async function schema(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, ["connection", "table", "filter", "limit", "offset"]);
  const { connection, engine } = await connect(call, args);
  const all = await engine.tables(call.signal);
  const table = text(args, "table", 200);
  if (table !== undefined) {
    const found = findTable(all, table);
    if (!found) {
      const near = all
        .filter((entry) => entry.name.toLowerCase().includes(table.toLowerCase()))
        .slice(0, 8);
      throw new DbError(
        `No table or view "${table}"${near.length === 0 ? "" : `; did you mean ${near.map((entry) => entry.name).join(", ")}?`}`,
      );
    }
    const detail = await engine.detail(found.name, call.signal);
    const meta: Meta[] = [
      via(connection),
      ...(found.rows === undefined ? [] : [{ key: "rows (estimate)", value: String(found.rows) }]),
    ];
    const extras = detail.extras.map(([key, value]) => ({
      key: clip(key, 64),
      value: clip(value, 300),
    }));
    const columns = detail.columns.map((column) => [
      clip(column.name, 300),
      clip(column.type, 300),
      column.nullable ? "yes" : "no",
      clip(column.default, call.config.cellChars),
      column.key,
    ]);
    return {
      type: "schema",
      summary: `${found.name}: ${found.kind} with ${plural(columns.length, "column")}`,
      count: columns.length,
      truncated: columns.length > 200 || extras.length > MAX_META,
      columns: ["Column", "Type", "Null", "Default", "Key"],
      rows: columns.slice(0, 200),
      meta: [...meta, ...extras].slice(0, MAX_META),
      text: [...meta, ...extras]
        .slice(MAX_META)
        .map((entry) => `${entry.key}: ${entry.value}`)
        .join("\n"),
    };
  }
  const filter = text(args, "filter", 100)?.toLowerCase();
  const listed = all.filter(
    (entry) => filter === undefined || entry.name.toLowerCase().includes(filter),
  );
  const limit = whole(args, "limit", 1, MAX_ROWS) ?? call.config.rows;
  const offset = whole(args, "offset", 0, 100000) ?? 0;
  const rows = listed
    .slice(offset, offset + limit)
    .map((entry) => [
      clip(entry.name, 300),
      entry.kind,
      entry.rows === undefined ? "" : String(entry.rows),
      clip(
        entry.columns
          .map((column) => `${column.name} ${column.type}${column.key === "" ? "" : " PK"}`)
          .join(", "),
        Math.min(300, call.config.cellChars * 2),
      ),
    ]);
  const more = offset + rows.length < listed.length;
  return {
    type: "schema",
    summary: `${plural(listed.length, "table")}${filter === undefined ? "" : ` matching "${filter}"`} in ${connection.id}`,
    count: rows.length,
    truncated: more,
    columns: ["Table", "Kind", "Rows (estimate)", "Columns"],
    rows,
    meta: [
      via(connection),
      ...(more ? [{ key: "next", value: `offset ${offset + rows.length}` }] : []),
    ],
    text:
      rows.length === 0 && all.length === 0
        ? "The database has no tables."
        : more
          ? `More tables follow: call again with offset ${offset + rows.length}. Pass table for one table's columns, indexes and keys.`
          : "Pass table for one table's columns, indexes and keys.",
  };
}

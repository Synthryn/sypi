import type { Connection, Configuration } from "./config.ts";

/** One page of a result: the cells are text, null for a database NULL. */
export interface Page {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly (string | null)[])[];
  /** The statement has more rows than this page holds (or than the byte cap let through). */
  readonly more: boolean;
  /** Rows changed by a write, when the engine says. */
  readonly affected: number | undefined;
  /** Something about the page worth telling (a cut-off, for example). */
  readonly note: string;
}
export interface Window {
  readonly offset: number;
  readonly limit: number;
  readonly signal: AbortSignal | undefined;
}
export interface ColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly default: string;
  /** `PK`, or empty. */
  readonly key: string;
}
export interface TableInfo {
  /** As the database spells it, with its schema when it is not the default one. */
  readonly name: string;
  readonly kind: string;
  readonly rows: number | undefined;
  readonly columns: readonly ColumnInfo[];
}
/** What a table has besides its columns: indexes and constraints, as label and definition. */
export interface Detail {
  readonly columns: readonly ColumnInfo[];
  readonly extras: readonly (readonly [string, string])[];
}

/** A database: runs one statement at a time, reads inside the database's own read-only mode. */
export interface Engine {
  /** `sql` is already one read statement. The database refuses to write whatever it says. */
  read(sql: string, window: Window): Promise<Page>;
  /** `sql` is one statement the user approved. */
  write(sql: string, signal: AbortSignal | undefined): Promise<Page>;
  tables(signal?: AbortSignal): Promise<readonly TableInfo[]>;
  detail(table: string, signal?: AbortSignal): Promise<Detail>;
  /** Whether the connected role is a superuser, whom no deny list or read-only mode can contain. */
  superuser?(signal?: AbortSignal): Promise<boolean>;
}

export interface Context {
  readonly config: Configuration;
  readonly connection: Connection;
  readonly workspace: string;
  /** The password the host handed over for this call, when the connection uses a stored secret. */
  readonly secret?: string;
}

/** A page cut out of the client's parsed output, whose first row holds the column names. */
export function pageOf(
  [head = [], ...body]: (string | null)[][],
  truncated: boolean,
  window: Window,
  maxBytes: number,
): Page {
  // A cut-off output ends inside a row: that one is not trusted.
  const rows = truncated ? body.slice(0, -1) : body;
  const enough = rows.length > window.offset + window.limit;
  return {
    columns: head.map((name) => name ?? ""),
    rows: rows.slice(window.offset, window.offset + window.limit),
    more: enough || truncated,
    affected: undefined,
    note: truncated && !enough ? `Output stopped at maxOutputBytes (${maxBytes}).` : "",
  };
}

/** The table a name asks for, matched exactly first and then ignoring case. */
export function findTable(tables: readonly TableInfo[], name: string): TableInfo | undefined {
  const lower = name.toLowerCase();
  return (
    tables.find((table) => table.name === name) ??
    tables.find((table) => table.name.toLowerCase() === lower) ??
    tables.find((table) => table.name.toLowerCase().endsWith(`.${lower}`))
  );
}

/** A table name (`schema.name` or bare) quoted for the dialect, so it can sit in a SELECT. */
export function quoteName(kind: Connection["kind"], name: string): string {
  const [open, close] = kind === "mysql" ? ["`", "`"] : ['"', '"'];
  return (kind === "sqlite" ? [name] : name.split("."))
    .map((part) => `${open}${part.replaceAll(close, close + close)}${close}`)
    .join(".");
}

/** Introspection rows with every NULL written as an empty string. */
export const plain = (rows: readonly (readonly (string | null)[])[]): string[][] =>
  rows.map((row) => row.map((cell) => cell ?? ""));

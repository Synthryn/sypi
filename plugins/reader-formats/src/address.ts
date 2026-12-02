import { closeSync, openSync, readSync } from "node:fs";
import { detect, listArchive, NoEntry, readMember } from "./archive.ts";
import { locate, NotFile, Unsupported, type Located } from "./paths.ts";
import { LIST_TABLES, querySqlite, type QueryResult } from "./sqlite.ts";
import type { Context } from "./tools.ts";

const MB = 1024 * 1024;
/** The host takes at most 262144 characters of text from an address call. */
const MAX_TEXT = 260_000;
/** Bytes of one archive entry shown; the runtime pages the text with `:lines`. */
const ENTRY_BYTES = 250_000;
const MAX_ROWS = 1000;

export const ADDRESS_USAGE =
  "@reader-formats/<file in the workspace>: a SQLite file lists its tables; /<table>?limit=&offset=&where=&order= pages one; ?q=SELECT ... runs one read-only statement. A zip, tar or tar.gz (also .jar, .docx, .xlsx, .epub) lists its entries; /<folder>/ lists a folder and /<entry> reads one text entry.";

const clean = (text: string): string => Buffer.from(text).toString();
const clip = (text: string): string =>
  text.length > MAX_TEXT
    ? `${text.slice(0, MAX_TEXT)}\n[cut at ${MAX_TEXT} characters; narrow the request]`
    : text;
const normal = (path: string): string => path.replace(/^\.?\//u, "");
const sized = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : `${Math.ceil(bytes / 1024)} KiB`;

/** The workspace file a path starts with, and the rest of the path below it (a table or an entry). */
function target(ctx: Context, path: string): { file: Located; inner: string } {
  const segments = path.split("/").filter(Boolean);
  for (let count = 1; count <= segments.length; count++) {
    try {
      const file = locate(ctx.workspace, segments.slice(0, count).join("/"), 4096 * MB);
      const rest = segments.slice(count).join("/");
      return { file, inner: rest !== "" && path.endsWith("/") ? `${rest}/` : rest };
    } catch (error) {
      // Only a name that is no file may be shortened to a file above it; a refusal is final.
      if (!(error instanceof NotFile)) throw error;
    }
  }
  throw new Error(`No file in the workspace at ${segments.join("/")}`);
}

function sniffSqlite(file: string): boolean {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    return head.toString("latin1") === "SQLite format 3\0";
  } finally {
    closeSync(fd);
  }
}

function selectors(query: string, allowed: readonly string[]): URLSearchParams {
  const found = new URLSearchParams(query);
  for (const key of found.keys())
    if (!allowed.includes(key))
      throw new Error(
        allowed.length === 0
          ? "archives take :lines selectors, no ?query"
          : `unknown ?${key}= selector; databases take ${allowed.join(", ")}`,
      );
  return found;
}

function whole(value: string | null, name: string, min: number, max: number, fallback: number) {
  if (value === null) return fallback;
  const number = /^\d{1,15}$/u.test(value) ? Number(value) : Number.NaN;
  if (!(number >= min && number <= max))
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return number;
}

function rowsText(result: QueryResult, offset: number): string {
  const lines =
    result.rows.length === 0
      ? ["(no rows)"]
      : [result.columns.join(" | "), ...result.rows.map((row) => row.join(" | "))];
  if (result.more) lines.push(`[more rows; continue with ?offset=${offset + result.rows.length}]`);
  return lines.join("\n");
}

async function sqliteText(
  ctx: Context,
  file: Located,
  inner: string,
  query: string,
): Promise<string> {
  if (file.size > 1024 * MB)
    throw new Error(`${file.rel} is ${file.size} bytes; the limit is ${1024 * MB} bytes`);
  const given = selectors(query, ["q", "where", "order", "limit", "offset"]);
  const limit = whole(given.get("limit"), "limit", 1, MAX_ROWS, 50);
  const offset = whole(given.get("offset"), "offset", 0, Number.MAX_SAFE_INTEGER, 0);
  const run = (sql: string, rows: number, skip: number) =>
    querySqlite({ file: file.abs, sql, limit: rows, offset: skip }, ctx.queryEntry);
  const [sql, where, order] = [given.get("q"), given.get("where"), given.get("order")];
  if (sql !== null) {
    if (inner !== "") throw new Error("?q= is a whole-database query; drop the table");
    if (where !== null || order !== null)
      throw new Error("?q= is the whole statement; put where and order in it");
    return rowsText(await run(sql, limit, offset), offset);
  }
  if (inner === "") {
    const tables = await run(LIST_TABLES, MAX_ROWS, 0);
    return tables.rows.length === 0
      ? "(no tables)"
      : tables.rows.map(([name, type, columns]) => `${name}  ${type}  ${columns}`).join("\n");
  }
  if (where?.includes(";") || order?.includes(";")) throw new Error("where and order take no ;");
  const table = inner.replace(/\/$/u, "");
  try {
    const statement = `SELECT * FROM "${table.replaceAll('"', '""')}"${where ? ` WHERE ${where}` : ""}${order ? ` ORDER BY ${order}` : ""}`;
    return rowsText(await run(statement, limit, offset), offset);
  } catch (error) {
    if (error instanceof Error && /no such table/iu.test(error.message))
      throw new Error(`no table or view "${table}"; the bare database path lists them`, {
        cause: error,
      });
    throw error;
  }
}

async function archiveText(
  ctx: Context,
  file: Located,
  inner: string,
  query: string,
): Promise<string> {
  selectors(query, []);
  const options = { signal: ctx.signal };
  const listed = async (prefix: string, absent?: Error): Promise<string> => {
    const { entries, capped } = await listArchive(file.abs, file.size, options);
    const found = entries.filter((entry) => normal(entry.path).startsWith(prefix));
    if (found.length === 0) throw absent ?? new Error(`nothing in the archive under "${prefix}"`);
    const lines = found.map(
      (entry) => `${(entry.dir ? "dir" : sized(entry.size)).padStart(10)}  ${entry.path}`,
    );
    return capped ? `${lines.join("\n")}\n[listing cut at the entry limit]` : lines.join("\n");
  };
  if (inner === "") return listed("");
  if (inner.endsWith("/")) return listed(normal(inner));
  let member;
  try {
    member = await readMember(file.abs, file.size, inner, ENTRY_BYTES, options);
  } catch (error) {
    // A name that is no entry, or names a folder, lists what is under it.
    if (error instanceof NoEntry) return listed(`${normal(inner)}/`, error);
    throw error;
  }
  if (member.head.subarray(0, 8000).includes(0)) throw new Error(`${inner} is binary`);
  const body = new TextDecoder("utf-8").decode(member.head);
  return member.more
    ? `${body.replace(/\uFFFD$/u, "")}\n[entry cut at ${sized(ENTRY_BYTES)} of ${sized(member.size)}]`
    : body;
}

/** `@reader-formats/<file>[/<table or entry>]?query`: what is inside a SQLite database or an archive of the workspace. */
export async function readAddress(
  ctx: Context,
  request: { readonly path: string; readonly query: string },
): Promise<{ text: string }> {
  if (request.path.split("/").every((segment) => segment === "")) return { text: ADDRESS_USAGE };
  const { file, inner } = target(ctx, request.path);
  let text: string;
  if (sniffSqlite(file.abs)) text = await sqliteText(ctx, file, inner, request.query);
  else {
    try {
      detect(file.abs);
    } catch (error) {
      if (error instanceof Unsupported)
        throw new Unsupported(`${file.rel} is not a SQLite database, zip, tar or tar.gz`);
      throw error;
    }
    text = await archiveText(ctx, file, inner, request.query);
  }
  return { text: clean(clip(text)) };
}

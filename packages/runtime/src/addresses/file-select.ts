import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { splitSelectors, type MetaRange } from "../../../protocol/src/meta-address.ts";
import { filePath } from "../tools/managed-files/identity.ts";
import type { ManagedFileToolResult } from "../tools/managed-files/types.ts";
import { archiveKind, listArchive, readArchiveEntry, type ArchiveKind } from "./file-archive.ts";
import { querySqlite, type SqliteRequest, type SqliteResult } from "./file-sqlite.ts";
import { AddressError, clipText, intQuery, lineRange } from "./types.ts";

/** A plain file path with the selectors the read tool understands: lines, `:raw`, and `?query`. */
export interface FileTarget {
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly range?: MetaRange;
}

/** The read tool's own gated reads, which this module wraps; it never opens a file the gate refused. */
export interface FileIo {
  readonly root: string;
  /** The whole file as text (the read tool's `read`). */
  whole(path: string): Promise<ManagedFileToolResult>;
  /** A one-byte read: the same grant, consent and journal as any read, for formats read from disk here. */
  gate(path: string): Promise<ManagedFileToolResult>;
  /** The model's view of a whole file's text (line anchors or numbers when the run uses them). */
  view(text: string): string;
}

/** A path inside a database or archive: `<container>[:inner]`. */
const CONTAINER = /^(.+?\.(?:zip|tar|tgz|tar\.gz|sqlite3?|db3?))(?::(.*))?$/iu;
const JSON_FILE = /\.(?:json|jsonl|ndjson)$/iu;
const MAX_TEXT_BYTES = 64 * 1024;
const MAX_ENTRY_BYTES = 1024 * 1024;

/** Whether a plain file path carries a selector, a database or an archive for `readTarget` to handle. */
export const selects = (target: FileTarget): boolean =>
  target.range !== undefined || Object.keys(target.query).length > 0 || CONTAINER.test(target.path);

/**
 * The selectors on a model's plain file path, or undefined when it is an ordinary path. A path that
 * exists as written is never split (`notes:v2.txt`), except that databases and archives still list.
 */
export function plainTarget(root: string, path: string): FileTarget | AddressError | undefined {
  if (!/[:?]/u.test(path) && !CONTAINER.test(path)) return undefined;
  const split = existsSync(resolve(root, path)) ? { path, query: {} } : splitSelectors(path);
  if ("error" in split) return new AddressError(split.error);
  return selects(split) ? split : undefined;
}

const completed = (text: string): ManagedFileToolResult => {
  const bytes = Buffer.byteLength(text);
  return {
    status: "completed",
    operation: "read-range",
    offset: 0,
    requestedBytes: bytes,
    bytesRead: bytes,
    eof: true,
    encoding: "utf-8",
    text,
  };
};

const rejected = (error: unknown): ManagedFileToolResult => {
  if (!(error instanceof AddressError)) throw error;
  return { status: "rejected", reason: error.message };
};

const sized = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : `${Math.ceil(bytes / 1024)} KiB`;

/** A rendered listing or table, paged by `:lines` and cut at 64 KiB. */
const shown = (text: string, range: MetaRange | undefined): string =>
  clipText(lineRange(text, range), MAX_TEXT_BYTES);

function rowsText(result: SqliteResult, offset: number): string {
  const lines =
    result.rows.length === 0
      ? ["(no rows)"]
      : [result.columns.join(" | "), ...result.rows.map((row) => row.join(" | "))];
  if (result.more) lines.push(`[more rows; continue with ?offset=${offset + result.rows.length}]`);
  return lines.join("\n");
}

async function readSqlite(
  file: string,
  inner: string | undefined,
  target: FileTarget,
): Promise<string> {
  const { query } = target;
  const paged = {
    offset: intQuery(target, "offset", 0, 0, Number.MAX_SAFE_INTEGER),
    limit: intQuery(target, "limit", 50, 1, 1000),
  };
  let request: SqliteRequest;
  if (query["q"] !== undefined) {
    if (inner !== undefined)
      throw new AddressError("?q= is a whole-database query; drop the table");
    if (query["where"] !== undefined || query["order"] !== undefined)
      throw new AddressError("?q= is the whole statement; put where and order in it");
    request = { file, mode: "sql", sql: query["q"], ...paged };
  } else if (inner !== undefined && inner !== "") {
    request = {
      file,
      mode: "table",
      table: inner,
      where: query["where"],
      order: query["order"],
      ...paged,
    };
  } else {
    request = { file, mode: "tables", offset: 0, limit: 1000 };
  }
  const result = await querySqlite(request);
  if (request.mode !== "tables") return rowsText(result, paged.offset);
  return result.rows.length === 0
    ? "(no tables)"
    : result.rows.map(([name, type, columns]) => `${name}  ${type}  ${columns}`).join("\n");
}

async function readArchive(
  file: string,
  kind: ArchiveKind,
  inner: string | undefined,
): Promise<string> {
  const listed = async (prefix: string): Promise<string> => {
    const entries = (await listArchive(file, kind)).filter((entry) =>
      entry.path.replace(/^\.?\//u, "").startsWith(prefix),
    );
    if (entries.length === 0) throw new AddressError(`nothing in the archive under "${prefix}"`);
    return entries
      .map(
        (entry) =>
          `${entry.dir ? "dir".padStart(10) : sized(entry.size).padStart(10)}  ${entry.path}`,
      )
      .join("\n");
  };
  if (inner === undefined || inner === "") return listed("");
  if (inner.endsWith("/")) return listed(inner.replace(/^\.?\//u, ""));
  const member = await readArchiveEntry(file, kind, inner, MAX_ENTRY_BYTES);
  if (member === undefined) return listed(`${inner.replace(/^\.?\//u, "")}/`);
  if (member.head.subarray(0, 8000).includes(0)) throw new AddressError(`${inner} is binary`);
  const body = member.head.toString("utf8");
  return member.more
    ? `${body}\n[entry cut at ${sized(MAX_ENTRY_BYTES)} of ${sized(member.size)}]`
    : body;
}

type Step =
  | { readonly key: string }
  | { readonly index: number }
  | { readonly from: number | undefined; readonly to: number | undefined }
  | "all";

/** A jq-like subset: `.a.b`, `["odd key"]`, `[0]`, `[-1]`, `[2:5]`, `[*]`, then `| length`, `| keys` or `| type`. */
function parseQuery(query: string): { steps: Step[]; pipe: string | undefined } {
  const [path = "", ...rest] = query.split(/\s*\|\s*/u);
  if (rest.length > 1) throw new AddressError("only one trailing | length, | keys or | type");
  const pipe = rest[0];
  if (pipe !== undefined && !["length", "keys", "type"].includes(pipe))
    throw new AddressError(`unsupported function ${pipe}; use length, keys or type`);
  const steps: Step[] = [];
  let text = path.trim() === "." ? "" : path.trim();
  while (text !== "") {
    text = text.replace(/^\.(?=\[)/u, "");
    const key = /^\.?([A-Za-z_$][\w$-]*)/u.exec(text);
    if (key !== null) {
      steps.push({ key: key[1] ?? "" });
      text = text.slice(key[0].length);
      continue;
    }
    const [whole, quoted, index, from, to, star] =
      /^\[(?:"((?:[^"\\]|\\.)*)"|(-?\d+)|(-?\d*):(-?\d*)|(\*))\]/u.exec(text) ?? [];
    if (whole === undefined) throw new AddressError(`cannot read the query at "${text}"`);
    if (quoted !== undefined) steps.push({ key: JSON.parse(`"${quoted}"`) as string });
    else if (index !== undefined) steps.push({ index: Number(index) });
    else if (star !== undefined) steps.push("all");
    else steps.push({ from: from ? Number(from) : undefined, to: to ? Number(to) : undefined });
    text = text.slice(whole.length);
  }
  return { steps, pipe };
}

const typeOf = (value: unknown): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

function step(values: readonly unknown[], at: Step): unknown[] {
  return values.flatMap((value): unknown[] => {
    const record =
      typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
    if (at === "all")
      return Array.isArray(value) ? value : record === undefined ? [] : Object.values(record);
    if ("key" in at)
      return record !== undefined && !Array.isArray(value) && Object.hasOwn(record, at.key)
        ? [record[at.key]]
        : [];
    if (!Array.isArray(value) && typeof value !== "string") return [];
    if ("index" in at) {
      const found = value.at(at.index);
      return found === undefined ? [] : [found];
    }
    return [value.slice(at.from, at.to)];
  });
}

/** Parses JSON, falling back to JSON Lines (one value per line) as an array. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const lines = text.split("\n").filter((line) => line.trim() !== "");
    try {
      if (lines.length > 1) return lines.map((line) => JSON.parse(line) as unknown);
    } catch {
      // The whole-document error below is the useful one.
    }
    throw new AddressError(
      `not valid JSON: ${error instanceof Error ? error.message : "parse error"}`,
    );
  }
}

function queryJson(text: string, target: FileTarget, query: string): string {
  const { steps, pipe } = parseQuery(query);
  let values: unknown[] = [parseJson(text)];
  for (const at of steps) values = step(values, at);
  if (values.length === 0) throw new AddressError("the query matched nothing");
  let result: unknown = steps.includes("all") ? values : values[0];
  if (pipe === "type") result = typeOf(result);
  else if (pipe === "length" || pipe === "keys") {
    const container = typeof result === "object" && result !== null ? result : undefined;
    if (pipe === "length" && (typeof result === "string" || Array.isArray(result)))
      result = result.length;
    else if (pipe === "length" && container) result = Object.keys(container).length;
    else if (pipe === "keys" && container)
      result = Array.isArray(container)
        ? container.map((_, index) => index)
        : Object.keys(container);
    else throw new AddressError(`${pipe} is not defined for ${typeOf(result)}`);
  }
  if (!Array.isArray(result)) return JSON.stringify(result, null, 2) ?? "null";
  const offset = intQuery(target, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = intQuery(target, "limit", 50, 1, 1000);
  const page = result.slice(offset, offset + limit);
  const end = offset + page.length;
  return `${JSON.stringify(page, null, 2)}\n[items ${offset}-${Math.max(offset, end - 1)} of ${result.length}${end < result.length ? `; continue with offset=${end}` : ""}]`;
}

/**
 * Reads a plain file with selectors: `:lines`/`:raw` on text, `?q=` on JSON, tables of a SQLite
 * database, entries of a zip/tar/tar.gz. Everything goes through the read tool's gate first.
 */
export async function readTarget(io: FileIo, target: FileTarget): Promise<ManagedFileToolResult> {
  try {
    const container = CONTAINER.exec(target.path);
    if (container !== null) {
      const [, file = "", inner] = container;
      const gated = await io.gate(file);
      if (gated.status !== "completed") return gated;
      const absolute = filePath(io.root, file).path;
      const kind = archiveKind(file);
      const allowed = kind === undefined ? ["q", "where", "order", "limit", "offset"] : [];
      const stray = Object.keys(target.query).find((key) => !allowed.includes(key));
      if (stray !== undefined)
        throw new AddressError(
          kind === undefined
            ? `unknown ?${stray}= selector; databases take q, where, order, limit and offset`
            : "archives take :lines selectors, no ?query",
        );
      const text =
        kind === undefined
          ? await readSqlite(absolute, inner, target)
          : await readArchive(absolute, kind, inner);
      return completed(shown(text, target.range));
    }
    const whole = await io.whole(target.path);
    if (whole.status !== "completed" || whole.operation !== "read") return whole;
    const { query } = target;
    const queried = JSON_FILE.test(target.path) ? ["q", "offset", "limit"] : [];
    const stray = Object.keys(query).find((key) => !queried.includes(key));
    if (stray !== undefined)
      throw new AddressError(
        queried.length === 0
          ? `?${stray}= selects nothing in ${target.path}; ?q= is for JSON files and SQLite databases`
          : `unknown ?${stray}= selector; JSON files take ?q=, &offset= and &limit=`,
      );
    if (query["q"] !== undefined)
      return completed(shown(queryJson(whole.text, target, query["q"]), target.range));
    if (query["offset"] !== undefined || query["limit"] !== undefined)
      throw new AddressError("&offset= and &limit= page a ?q= result");
    const { range } = target;
    // A raw read is the file's bytes as text; otherwise the view the run's edit format reads.
    return completed(lineRange(range?.raw === true ? whole.text : io.view(whole.text), range));
  } catch (error) {
    return rejected(error);
  }
}

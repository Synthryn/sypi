import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { listArchive, readMember } from "./archive.ts";
import { parseJson, queryJson } from "./json.ts";
import { openDocument } from "./office.ts";
import { locate, Unsupported } from "./paths.ts";
import { openPdf } from "./pdf.ts";
import { LIST_TABLES, querySqlite, type QueryRequest, type QueryResult } from "./sqlite.ts";

export interface Output {
  kind:
    | "pdf"
    | "docx"
    | "xlsx"
    | "pptx"
    | "zip"
    | "tar"
    | "tar.gz"
    | "sqlite"
    | "json"
    | "unsupported";
  path: string;
  size: number;
  /** Pages, entries, rows or characters, depending on the kind. */
  count: number;
  summary: string;
  text: string;
  truncated: boolean;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  entries: { path: string; size: number; dir: boolean }[];
}

export interface Context {
  readonly workspace: string;
  /** Bundle entry the SQLite query child re-runs for deadline-protected SQLite queries. */
  readonly queryEntry: string;
  /** Most pages, slides or sheets one read returns (package setting `maxPages`); defaults to 50. */
  readonly maxPages?: number | undefined;
  /** Aborted when the host cancels the call; long archive scans stop. */
  readonly signal?: AbortSignal | undefined;
}

const MB = 1024 * 1024;
const OUTPUT_BYTES = 40000;
const TEXT_CHARS = 16000;
/** The host accepts at most 128 entries per array and 16384 UTF-8 bytes per string. */
const ENTRIES = 128;
export const DEFAULT_MAX_PAGES = 50;
const DEFAULT_PDF_PAGES = 10;

const blank = (kind: Output["kind"], path: string, size: number): Output => ({
  kind,
  path,
  size,
  count: 0,
  summary: "",
  text: "",
  truncated: false,
  meta: [],
  columns: [],
  rows: [],
  entries: [],
});

const object = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid input");
  return Object.fromEntries(Object.entries(value));
};
const integer = (value: unknown, name: string, min: number, max: number, fallback: number) => {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return value;
};
const optionalString = (value: unknown, name: string, max: number): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max)
    throw new Error(`${name} must be a string of at most ${max} characters`);
  return value;
};

/** "3", "2-4", "5-" (to the end) or a comma list; pages are 1-based. */
export function parsePages(spec: string, count: number, unit = "pages"): number[] {
  const wanted = new Set<number>();
  for (const part of spec.split(",")) {
    const m = /^\s*(\d+)?\s*(-)?\s*(\d+)?\s*$/u.exec(part);
    if (!m || (!m[1] && !m[3]))
      throw new Error(`Invalid page range "${part.trim()}"; use e.g. 1-3,7`);
    const from = m[1] ? Number(m[1]) : 1;
    const to = m[2] ? (m[3] ? Number(m[3]) : count) : from;
    if (from < 1 || to < from) throw new Error(`Invalid page range "${part.trim()}"`);
    for (let page = from; page <= Math.min(to, count); page++) wanted.add(page);
  }
  const pages = [...wanted].toSorted((a, b) => a - b);
  if (pages.length === 0)
    throw new Error(`The file has ${count} ${unit}; none of the requested pages exist`);
  return pages;
}

function decodeText(head: Buffer, partial: boolean): string {
  if (head.subarray(0, 8000).includes(0)) throw new Error("The entry is binary, not text");
  const text = new TextDecoder("utf-8").decode(head);
  return partial ? text.replace(/\uFFFD$/u, "") : text;
}

async function pdfRead(ctx: Context, input: Record<string, unknown>): Promise<Output> {
  const file = locate(ctx.workspace, input["path"], 50 * MB);
  const spec = optionalString(input["pages"], "pages", 64);
  const pdf = openPdf(readFileSync(file.abs));
  const limit = ctx.maxPages ?? DEFAULT_MAX_PAGES;
  const all = parsePages(spec ?? `1-${Math.min(DEFAULT_PDF_PAGES, limit)}`, pdf.pages.length);
  const pages = all.slice(0, limit);
  const out = blank("pdf", file.rel, file.size);
  out.count = pdf.pages.length;
  out.meta.push(
    { key: "Pages", value: String(pdf.pages.length) },
    { key: "PDF version", value: pdf.version },
  );
  for (const [key, value] of pdf.info) out.meta.push({ key, value });
  const parts: string[] = [];
  for (const page of pages)
    parts.push(`--- page ${page} ---\n${pdf.text(page - 1) || "(no extractable text)"}`);
  const joined = parts.join("\n\n");
  out.text = joined.slice(0, TEXT_CHARS);
  out.truncated =
    joined.length > TEXT_CHARS ||
    all.length > pages.length ||
    (spec === undefined && pdf.pages.length > pages.length);
  const first = pages[0];
  const last = pages.at(-1);
  out.summary = `PDF, ${pdf.pages.length} pages; read ${first === last ? `page ${first}` : `pages ${first}-${last}`}`;
  return out;
}

async function documentRead(ctx: Context, input: Record<string, unknown>): Promise<Output> {
  const file = locate(ctx.workspace, input["path"], 200 * MB);
  const spec = optionalString(input["pages"], "pages", 64);
  const limit = ctx.maxPages ?? DEFAULT_MAX_PAGES;
  const doc = await openDocument(file.abs, file.size, TEXT_CHARS);
  const out = blank(doc.kind, file.rel, file.size);
  out.count = doc.count;
  out.meta.push({
    key: `${doc.unit[0]?.toUpperCase()}${doc.unit.slice(1)}s`,
    value: String(doc.count),
  });
  if (doc.count === 0) {
    out.summary = `${doc.kind}, no ${doc.unit}s`;
    return out;
  }
  const all = parsePages(
    spec ?? `1-${Math.min(DEFAULT_PDF_PAGES, limit)}`,
    doc.count,
    `${doc.unit}s`,
  );
  const wanted = all.slice(0, limit);
  const parts: string[] = [];
  let used = 0;
  let cut = false;
  for (const number of wanted) {
    if (used > TEXT_CHARS) {
      cut = true;
      break;
    }
    const unit = await doc.read(number - 1);
    const text = `--- ${unit.label} ---\n${unit.text || "(no text)"}`;
    parts.push(text);
    used += text.length + 2;
  }
  const joined = parts.join("\n\n");
  out.text = joined.slice(0, TEXT_CHARS);
  out.truncated =
    cut ||
    joined.length > TEXT_CHARS ||
    all.length > wanted.length ||
    (spec === undefined && doc.count > wanted.length);
  const first = wanted[0];
  const last = wanted.at(-1);
  out.summary = `${doc.kind}, ${doc.count} ${doc.unit}s; read ${first === last ? `${doc.unit} ${first}` : `${doc.unit}s ${first}-${last}`}`;
  return out;
}

async function archiveList(ctx: Context, input: Record<string, unknown>): Promise<Output> {
  const file = locate(ctx.workspace, input["path"], 4096 * MB);
  const prefix = optionalString(input["prefix"], "prefix", 1024) ?? "";
  const listing = await listArchive(file.abs, file.size, { signal: ctx.signal });
  const matching = listing.entries.filter((entry) => entry.path.startsWith(prefix));
  const out = blank(listing.kind, file.rel, file.size);
  out.count = matching.length;
  out.entries = matching.slice(0, ENTRIES).map(({ path, size, dir }) => ({ path, size, dir }));
  out.truncated = matching.length > ENTRIES || listing.capped;
  const files = matching.filter((entry) => !entry.dir).length;
  out.summary = `${listing.kind} archive, ${matching.length} entries (${files} files)`;
  return out;
}

async function archiveRead(ctx: Context, input: Record<string, unknown>): Promise<Output> {
  const file = locate(ctx.workspace, input["path"], 4096 * MB);
  const entry = optionalString(input["entry"], "entry", 1024);
  if (!entry) throw new Error("entry is required");
  const maxBytes = integer(input["maxBytes"], "maxBytes", 1, TEXT_CHARS, TEXT_CHARS);
  const member = await readMember(file.abs, file.size, entry, maxBytes, { signal: ctx.signal });
  const out = blank(member.kind, file.rel, file.size);
  out.text = decodeText(member.head, member.more);
  out.count = member.size;
  out.truncated = member.more;
  out.meta.push(
    { key: "Entry", value: member.path },
    { key: "Entry size", value: `${member.size} bytes` },
  );
  out.summary = `${basename(member.path)} from ${member.kind} archive`;
  return out;
}

function table(out: Output, result: QueryResult, limit: number): Output {
  out.columns = result.columns.slice(0, 64);
  out.rows = result.rows.map((row) => row.slice(0, 64));
  out.count = result.rows.length;
  out.truncated = result.more;
  out.summary = `${result.rows.length} row${result.rows.length === 1 ? "" : "s"}${result.more ? ` (limit ${limit})` : ""}`;
  return out;
}

async function sqliteQuery(ctx: Context, input: Record<string, unknown>): Promise<Output> {
  const file = locate(ctx.workspace, input["path"], 1024 * MB);
  const sql = optionalString(input["sql"], "sql", 4096);
  const limit = integer(input["limit"], "limit", 1, ENTRIES, 50);
  const out = blank("sqlite", file.rel, file.size);
  const run = (request: QueryRequest) =>
    querySqlite(request, ctx.queryEntry, undefined, ctx.signal);
  if (sql === undefined) {
    const tables = await run({ file: file.abs, sql: LIST_TABLES, limit: ENTRIES });
    const listed = table(out, tables, ENTRIES);
    listed.summary = `${tables.rows.length} table${tables.rows.length === 1 ? "" : "s"} and views`;
    return listed;
  }
  return table(out, await run({ file: file.abs, sql, limit }), limit);
}

async function jsonQuery(ctx: Context, input: Record<string, unknown>): Promise<Output> {
  const file = locate(ctx.workspace, input["path"], 20 * MB);
  const query = optionalString(input["query"], "query", 1024) ?? ".";
  const offset = integer(input["offset"], "offset", 0, 100 * MB, 0);
  const slice = queryJson(parseJson(readFileSync(file.abs, "utf8")), query, offset, TEXT_CHARS);
  const out = blank("json", file.rel, file.size);
  out.text = slice.text;
  out.count = slice.total;
  out.truncated = offset + slice.text.length < slice.total;
  out.summary = `${slice.type}; ${slice.total} characters${out.truncated ? `, showing from ${offset}` : ""}`;
  return out;
}

const size = (out: Output) => Buffer.byteLength(JSON.stringify(out));

function clipBytes(text: string, max: number): string {
  const bytes = Buffer.from(text);
  return bytes.length <= max
    ? text
    : bytes
        .subarray(0, max)
        .toString()
        .replace(/\uFFFD$/u, "");
}

// Lone surrogates become U+FFFD, which the host would otherwise reject.
const clean = (text: string) => Buffer.from(text).toString();

/** Makes the result acceptable to the host: well-formed strings, bounded text, and a bounded frame. */
export function fit(out: Output): Output {
  out.path = clean(out.path);
  out.summary = clean(out.summary);
  out.meta = out.meta.map((m) => ({ key: clean(m.key), value: clean(m.value) }));
  out.columns = out.columns.map(clean);
  out.rows = out.rows.map((row) => row.map(clean));
  out.entries = out.entries.map((e) => ({ ...e, path: clean(e.path) }));
  const text = clipBytes(clean(out.text), TEXT_CHARS);
  if (text !== out.text) out.truncated = true;
  out.text = text;
  while (size(out) > OUTPUT_BYTES) {
    out.truncated = true;
    if (out.rows.length > 1) out.rows.length = Math.floor(out.rows.length / 2);
    else if (out.entries.length > 1) out.entries.length = Math.floor(out.entries.length / 2);
    else if (out.text.length > 0)
      out.text = clipBytes(out.text, Math.floor(Buffer.byteLength(out.text) * 0.8));
    else break;
  }
  return out;
}

const handlers: Record<string, (ctx: Context, input: Record<string, unknown>) => Promise<Output>> =
  {
    "pdf.read": pdfRead,
    "document.read": documentRead,
    "archive.list": archiveList,
    "archive.read": archiveRead,
    "sqlite.query": sqliteQuery,
    "json.query": jsonQuery,
  };

export async function runTool(ctx: Context, id: string, input: unknown): Promise<Output> {
  const handler = Object.hasOwn(handlers, id) ? handlers[id] : undefined;
  if (!handler) throw new Error(`Unknown tool ${id}`);
  const request = object(input);
  try {
    return fit(await handler(ctx, request));
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    // The file was found but cannot be read: say so as a result the model can act on.
    const path = typeof request["path"] === "string" ? request["path"] : "";
    const out = blank("unsupported", path, 0);
    out.summary = error.message.slice(0, 256);
    return fit(out);
  }
}

/**
 * jardopi-plumber/ingest — turn a raw JSON/CSV blob into a rectangular `Table`.
 *
 * JSON: locate the array to tabularize (an explicit dotted `rootPath`, else the
 * top-level array, else the largest array-of-objects found by a bounded search,
 * else the whole thing as a single row), then flatten each element — nested
 * objects become dotted columns, arrays and over-deep subtrees are JSON-encoded
 * into a string cell. CSV: a small RFC-4180 state machine (quotes, `""` escapes,
 * embedded newlines), header row -> columns, cells lightly coerced to number /
 * boolean / null so `WHERE age > 30` works on text sources.
 *
 * Everything is deterministic and dependency-free (L7). All limits from
 * {@link LIMITS} are enforced here so an oversized source fails cleanly.
 */
import type { Cell, Column, ColumnType, Row, Table } from "./types.ts";
import { LIMITS, PlumberError } from "./types.ts";

/** Source encodings the tool understands; `auto` sniffs from the text. */
export type Format = "json" | "csv" | "auto";

export interface IngestOptions {
  format: Format;
  /** Dotted path to the array/object to tabularize (JSON only). */
  rootPath?: string;
  /** Display name for the resulting table. */
  name?: string;
  /** Where the blob came from, for the schema view. */
  source: string;
}

/** Normalize a raw blob into a `Table`, or throw `PlumberError` on bad input. */
export function ingest(text: string, options: IngestOptions): Table {
  const format = options.format === "auto" ? sniff(text) : options.format;
  const rows = format === "csv" ? parseCsv(text) : parseJson(text, options.rootPath);
  if (rows.length > LIMITS.maxRows) {
    throw new PlumberError(
      `source has ${rows.length} rows, over the ${LIMITS.maxRows} cap — narrow it with rootPath or a smaller slice`,
    );
  }
  const columns = inferColumns(rows);
  return {
    name:
      options.name?.trim() !== undefined && options.name.trim() !== ""
        ? options.name.trim()
        : "table",
    source: options.source,
    rootPath: format === "csv" ? "" : (options.rootPath ?? ""),
    columns,
    rows,
  };
}

/** Cheap format sniff: leading `{`/`[` is JSON, otherwise assume CSV. */
function sniff(text: string): Format {
  const head = text.trimStart()[0];
  return head === "{" || head === "[" ? "json" : "csv";
}

// ── JSON ────────────────────────────────────────────────────────────────────

function parseJson(text: string, rootPath: string | undefined): Row[] {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (error) {
    throw new PlumberError(
      `not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const target =
    rootPath !== undefined && rootPath.trim() !== ""
      ? resolvePath(root, rootPath.trim())
      : autoDetect(root);
  return tabularize(target);
}

/** Walk a dotted path; numeric segments index into arrays. */
function resolvePath(root: unknown, path: string): unknown {
  let current = root;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0) {
        throw new PlumberError(`rootPath segment "${segment}" is not an array index`);
      }
      current = current[index];
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      throw new PlumberError(`rootPath "${path}" does not resolve to a value`);
    }
    if (current === undefined) {
      throw new PlumberError(`rootPath "${path}" does not resolve to a value`);
    }
  }
  return current;
}

/**
 * Find the best array to tabularize without an explicit path: a top-level array
 * wins; otherwise the largest array-of-objects reachable by a bounded search
 * (so a `{ data: { items: [...] } }` envelope just works); otherwise the value
 * itself becomes a single-row table.
 */
function autoDetect(root: unknown): unknown {
  if (Array.isArray(root)) return root;
  let best: unknown[] | undefined;
  const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  while (queue.length > 0) {
    const node = queue.shift();
    if (node === undefined) break;
    if (node.depth > LIMITS.maxFlattenDepth) continue;
    const value = node.value;
    if (Array.isArray(value)) {
      if (value.some(isRecord) && (best === undefined || value.length > best.length)) {
        best = value;
      }
    } else if (isRecord(value)) {
      for (const key of Object.keys(value)) {
        queue.push({ value: value[key], depth: node.depth + 1 });
      }
    }
  }
  return best ?? root;
}

/** A resolved target (array or single value) becomes rows. */
function tabularize(target: unknown): Row[] {
  const elements = Array.isArray(target) ? target : [target];
  return elements.map(rowFrom);
}

/** One element -> one row. Objects flatten; a scalar/array becomes `{ value }`. */
function rowFrom(element: unknown): Row {
  if (isRecord(element)) {
    const row: Row = {};
    flatten(element, "", 0, row);
    return row;
  }
  return { value: toCell(element) };
}

/** Recursively flatten an object into dotted scalar columns. */
function flatten(obj: Record<string, unknown>, prefix: string, depth: number, out: Row): void {
  for (const key of Object.keys(obj)) {
    const column = prefix === "" ? key : `${prefix}.${key}`;
    const value = obj[key];
    if (isRecord(value) && depth < LIMITS.maxFlattenDepth) {
      flatten(value, column, depth + 1, out);
    } else {
      out[column] = toCell(value);
    }
  }
}

/** Collapse any JSON value to a scalar cell (arrays / deep objects -> string). */
function toCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return value as Cell;
  if (kind === "number") return Number.isFinite(value as number) ? (value as number) : null;
  // Array, object beyond the depth cap, or anything exotic: keep it queryable as
  // its JSON text rather than dropping it.
  return JSON.stringify(value);
}

// ── CSV ───────────────────────────────────────────────────────────────────

/** RFC-4180-ish parse: comma-separated, `"`-quoted, `""` escapes, CRLF/LF. */
function parseCsv(text: string): Row[] {
  const records = splitCsv(text);
  const header = records[0];
  if (header === undefined || header.length === 0 || (header.length === 1 && header[0] === "")) {
    return [];
  }
  const columns = header.map((name, i) => (name.trim() === "" ? `column${i + 1}` : name.trim()));
  const rows: Row[] = [];
  for (let r = 1; r < records.length; r++) {
    const record = records[r];
    if (record === undefined) continue;
    // A trailing blank line from a final newline is not a row.
    if (record.length === 1 && record[0] === "") continue;
    const row: Row = {};
    for (let c = 0; c < columns.length; c++) {
      const name = columns[c];
      if (name === undefined) continue;
      row[name] = coerce(record[c] ?? "");
    }
    rows.push(row);
  }
  return rows;
}

/** Split raw CSV text into an array of field-arrays via a small state machine. */
function splitCsv(text: string): string[][] {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;
  let i = 0;
  const pushField = (): void => {
    record.push(field);
    field = "";
  };
  const pushRecord = (): void => {
    pushField();
    records.push(record);
    record = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      pushField();
      i += 1;
    } else if (ch === "\n") {
      pushRecord();
      i += 1;
    } else if (ch === "\r") {
      // Swallow a lone CR or the CR of a CRLF.
      if (text[i + 1] === "\n") i += 1;
      pushRecord();
      i += 1;
    } else {
      field += ch;
      i += 1;
    }
  }
  // Flush the final field/record when the file has no trailing newline.
  if (field !== "" || record.length > 0) pushRecord();
  return records;
}

/** Light typing so numeric/boolean CSV cells compare correctly in WHERE. */
function coerce(raw: string): Cell {
  if (raw === "") return null;
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return raw;
}

// ── columns ─────────────────────────────────────────────────────────────────

/** Union the keys across all rows (bounded) and infer a type per column. */
function inferColumns(rows: Row[]): Column[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        order.push(key);
        if (order.length > LIMITS.maxColumns) {
          throw new PlumberError(
            `source has over ${LIMITS.maxColumns} columns — flatten less or narrow rootPath`,
          );
        }
      }
    }
  }
  return order.map((name) => ({ name, type: columnType(rows, name) }));
}

function columnType(rows: Row[], name: string): ColumnType {
  let found: ColumnType | undefined;
  for (const row of rows) {
    const value = row[name];
    if (value === undefined || value === null) continue;
    const kind: ColumnType =
      typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string";
    if (found === undefined) found = kind;
    else if (found !== kind) return "mixed";
  }
  return found ?? "null";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

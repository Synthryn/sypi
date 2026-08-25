/**
 * sypi-plumber/ingest — turn a raw JSON/CSV blob into a rectangular `Table`.
 *
 * JSON: locate the array to tabularize (an explicit dotted `rootPath`, else the
 * top-level array, else the largest array-of-objects found by a bounded search,
 * else the whole thing as a single row), then flatten each element — nested
 * objects become dotted columns, arrays and over-deep subtrees are JSON-encoded
 * into a string cell. CSV: a small RFC-4180 state machine (quotes, `""` escapes,
 * embedded newlines), header row -> columns, cells lightly coerced to number /
 * boolean / null so `WHERE age > 30` works on text sources.
 *
 * Everything is deterministic and dependency-free. All limits from
 * {@link LIMITS} are enforced here so an oversized source fails cleanly.
 */
import { LIMITS, PlumberError } from "./types.js";
export function ingest(text, options) {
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
function sniff(text) {
  const head = text.trimStart()[0];
  return head === "{" || head === "[" ? "json" : "csv";
}
// ── JSON ────────────────────────────────────────────────────────────────────
function parseJson(text, rootPath) {
  let root;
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
function resolvePath(root, path) {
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
 * No explicit path: prefer a top-level array, else the largest
 * array-of-objects found by bounded search, else the value itself.
 */
function autoDetect(root) {
  if (Array.isArray(root)) return root;
  let best;
  const queue = [{ value: root, depth: 0 }];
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
function tabularize(target) {
  const elements = Array.isArray(target) ? target : [target];
  return elements.map(rowFrom);
}
/** One element -> one row. Objects flatten; a scalar/array becomes `{ value }`. */
function rowFrom(element) {
  if (isRecord(element)) {
    const row = {};
    flatten(element, "", 0, row);
    return row;
  }
  return { value: toCell(element) };
}
function flatten(obj, prefix, depth, out) {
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
function toCell(value) {
  if (value === null || value === undefined) return null;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return value;
  if (kind === "number") return Number.isFinite(value) ? value : null;
  // Array, object beyond the depth cap, or anything exotic: keep it queryable as
  // its JSON text rather than dropping it.
  return JSON.stringify(value);
}
// ── CSV ───────────────────────────────────────────────────────────────────
/** RFC-4180-ish parse: comma-separated, `"`-quoted, `""` escapes, CRLF/LF. */
function parseCsv(text) {
  const records = splitCsv(text);
  const header = records[0];
  if (header === undefined || header.length === 0 || (header.length === 1 && header[0] === "")) {
    return [];
  }
  const columns = header.map((name, i) => (name.trim() === "" ? `column${i + 1}` : name.trim()));
  const rows = [];
  for (let r = 1; r < records.length; r++) {
    const record = records[r];
    if (record === undefined) continue;
    // A trailing blank line from a final newline is not a row.
    if (record.length === 1 && record[0] === "") continue;
    const row = {};
    for (let c = 0; c < columns.length; c++) {
      const name = columns[c];
      if (name === undefined) continue;
      row[name] = coerce(record[c] ?? "");
    }
    rows.push(row);
  }
  return rows;
}
function splitCsv(text) {
  const records = [];
  let field = "";
  let record = [];
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    record.push(field);
    field = "";
  };
  const pushRecord = () => {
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
function coerce(raw) {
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
function inferColumns(rows) {
  const seen = new Set();
  const order = [];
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
function columnType(rows, name) {
  let found;
  for (const row of rows) {
    const value = row[name];
    if (value === undefined || value === null) continue;
    const kind =
      typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string";
    if (found === undefined) found = kind;
    else if (found !== kind) return "mixed";
  }
  return found ?? "null";
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

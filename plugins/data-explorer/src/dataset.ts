import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, extname, relative, resolve, sep } from "node:path";
import type { Configuration } from "./config.ts";
import { records } from "./csv.ts";
import type { Schema } from "./filter.ts";
import { inferKinds, Refusal, type Cell } from "./infer.ts";
import { elements, lines } from "./jsonstream.ts";
import { query as pathQuery } from "./pathq.ts";

export type Format = "csv" | "json" | "jsonl" | "sqlite";
const MAX_COLUMNS = 200;

export interface Dataset {
  readonly format: Format;
  /** The path from the workspace root. */
  readonly file: string;
  readonly absolute: string;
  /** Changes when the file does. */
  readonly signature: string;
  readonly schema: Schema;
  /** SQLite table or JSON records path in use. */
  readonly table: string | undefined;
  readonly tables: readonly string[];
  /** The whole parsed JSON, when the file is small enough for the tree. */
  readonly value: unknown;
  readonly hasValue: boolean;
  readonly note: string;
  rows(): AsyncGenerator<Cell[]>;
}

const FORMATS: Readonly<Record<string, Format>> = {
  csv: "csv",
  tsv: "csv",
  json: "json",
  jsonl: "jsonl",
  ndjson: "jsonl",
  sqlite: "sqlite",
  sqlite3: "sqlite",
  db: "sqlite",
};

/** A workspace file's real path, refused when it is outside the workspace or not a plain file. */
export async function locate(workspace: string, file: string) {
  if (file === "" || file.includes("\0"))
    throw new Refusal("Give the data file's path in the workspace.");
  const root = await realpath(workspace);
  const target = resolve(root, file);
  let real: string;
  try {
    real = await realpath(target);
  } catch {
    throw new Refusal(`${file} does not exist in the workspace.`);
  }
  if (real !== root && !real.startsWith(root + sep))
    throw new Refusal(`${file} is outside the workspace.`);
  const info = await lstat(real);
  if (!info.isFile()) throw new Refusal(`${file} is not a file.`);
  return {
    absolute: real,
    relative: relative(root, real),
    size: info.size,
    signature: `${info.size}:${info.mtimeMs}`,
  };
}

const cellOf = (value: unknown): Cell =>
  value === null || value === undefined
    ? null
    : typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      ? value
      : JSON.stringify(value);

async function take<T>(source: AsyncGenerator<T>, count: number): Promise<T[]> {
  const out: T[] = [];
  try {
    for await (const item of source) {
      out.push(item);
      if (out.length >= count) break;
    }
  } finally {
    await source.return(undefined);
  }
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Columns from the keys of the sampled objects, in first-seen order; other values sit in `value`. */
function shapeOf(sample: readonly unknown[]) {
  const names: string[] = [];
  for (const item of sample)
    if (isRecord(item))
      for (const key of Object.keys(item))
        if (!names.includes(key) && names.length < MAX_COLUMNS) names.push(key);
  if (sample.some((item) => !isRecord(item)) || names.length === 0) names.push("value");
  const row = (item: unknown): Cell[] =>
    isRecord(item)
      ? names.map((key) => (key === "value" && !(key in item) ? null : cellOf(item[key])))
      : names.map((key) => (key === "value" ? cellOf(item) : null));
  return { names, row };
}

async function* mapped<T, U>(source: AsyncGenerator<T>, row: (item: T) => U): AsyncGenerator<U> {
  try {
    for await (const item of source) yield row(item);
  } finally {
    await source.return(undefined);
  }
}

async function* over<T>(items: readonly T[]): AsyncGenerator<T> {
  for (const item of items) yield item;
}

const uniqueNames = (names: readonly string[]) => {
  const seen = new Set<string>();
  return names.map((raw, i) => {
    let name = raw.trim() === "" ? `column ${i + 1}` : raw.trim();
    while (seen.has(name.toLowerCase())) name = `${name} (${i + 1})`;
    seen.add(name.toLowerCase());
    return name;
  });
};

function fromObjects(
  base: Omit<Dataset, "schema" | "rows">,
  sample: readonly unknown[],
  make: () => AsyncGenerator,
): Dataset {
  const { names, row } = shapeOf(sample);
  const first = sample.map(row);
  const kinds = inferKinds(first, names.length, false);
  return {
    ...base,
    schema: { columns: names, kinds, emptyIsNull: false },
    rows: () => mapped(make(), row),
  };
}

async function csvDataset(base: Omit<Dataset, "schema" | "rows">, config: Configuration) {
  const head = await take(records(base.absolute, config.delimiter), config.sampleRows + 1);
  if (head.length === 0) throw new Refusal(`${base.file} is empty.`);
  const width = Math.max(...head.map((record) => record.length));
  const names = config.header
    ? uniqueNames(Array.from({ length: width }, (_, i) => (head[0] as string[])[i] ?? ""))
    : Array.from({ length: width }, (_, i) => `column ${i + 1}`);
  if (names.length > MAX_COLUMNS)
    throw new Refusal(`${base.file} has more than ${MAX_COLUMNS} columns.`);
  const skip = config.header ? 1 : 0;
  const pad = (record: readonly string[]): Cell[] =>
    names.map((_, i) => (record[i] === "" ? null : (record[i] ?? null)));
  const kinds = inferKinds(head.slice(skip).map(pad), names.length, true);
  async function* rows() {
    let seen = 0;
    for await (const record of records(base.absolute, config.delimiter)) {
      if (seen++ < skip) continue;
      yield pad(record);
    }
  }
  return { ...base, schema: { columns: names, kinds, emptyIsNull: true }, rows } satisfies Dataset;
}

function sqliteValue(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint")
    return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (value instanceof Uint8Array) return `<blob ${value.length} bytes>`;
  return typeof value === "number" || typeof value === "string" ? value : JSON.stringify(value);
}

async function openSqlite(path: string) {
  // node:sqlite prints an experimental notice the first time it loads; the host log has no use for it.
  process.removeAllListeners("warning");
  const { DatabaseSync } = await import("node:sqlite");
  try {
    return new DatabaseSync(path, { readOnly: true });
  } catch {
    throw new Refusal("That file is not a SQLite database the plugin can read.");
  }
}

async function sqliteDataset(
  base: Omit<Dataset, "schema" | "rows">,
  requested: string,
  config: Configuration,
) {
  const db = await openSqlite(base.absolute);
  let tables: string[];
  try {
    tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => String(row["name"]));
  } catch {
    throw new Refusal("That file is not a SQLite database the plugin can read.");
  } finally {
    db.close();
  }
  if (tables.length === 0) throw new Refusal(`${base.file} has no tables.`);
  const table =
    requested === ""
      ? (tables[0] as string)
      : tables.find((name) => name.toLowerCase() === requested.toLowerCase());
  if (!table) throw new Refusal(`No table "${requested}". Tables: ${tables.join(", ")}.`);
  const sql = `SELECT * FROM "${table.replaceAll('"', '""')}"`;
  async function* rows(): AsyncGenerator<Cell[]> {
    const handle = await openSqlite(base.absolute);
    try {
      const statement = handle.prepare(sql);
      statement.setReturnArrays(true);
      statement.setReadBigInts(true);
      for (const row of statement.iterate()) yield (row as unknown as unknown[]).map(sqliteValue);
    } finally {
      handle.close();
    }
  }
  const probe = await openSqlite(base.absolute);
  let names: string[];
  try {
    names = probe
      .prepare(sql)
      .columns()
      .map((column) => column.name);
  } finally {
    probe.close();
  }
  const sample = await take(rows(), config.sampleRows);
  const kinds = inferKinds(sample, names.length, false);
  return {
    ...base,
    table,
    tables,
    schema: { columns: names, kinds, emptyIsNull: false },
    rows,
  } satisfies Dataset;
}

async function jsonDataset(
  base: Omit<Dataset, "schema" | "rows">,
  size: number,
  path: string,
  config: Configuration,
) {
  if (size > config.maxJsonKiB * 1024) {
    if (path !== "") throw new Refusal("A records path needs a JSON file under the size limit.");
    const sample = await take(elements(base.absolute), config.sampleRows);
    return fromObjects(
      { ...base, note: "Too large for the tree view; streaming the top-level array." },
      sample,
      () => elements(base.absolute),
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(await readFile(base.absolute, "utf8"));
  } catch {
    throw new Refusal(`${base.file} is not valid JSON.`);
  }
  const loaded = { ...base, value, hasValue: true };
  let list: unknown[] | undefined;
  if (path !== "") {
    const hits = pathQuery(value, path, 100000);
    if (hits.length === 0) throw new Refusal(`${path} selects nothing in ${base.file}.`);
    const only = hits[0]?.value;
    list = hits.length === 1 && Array.isArray(only) ? only : hits.map((hit) => hit.value);
  } else if (Array.isArray(value)) list = value;
  if (!list) {
    const key = isRecord(value)
      ? Object.keys(value).find((k) => Array.isArray(value[k]))
      : undefined;
    return {
      ...loaded,
      note: key
        ? `The top level is not an array: open it with a records path such as $.${key}.`
        : "The top level is not an array: use the tree view.",
      schema: { columns: [], kinds: [], emptyIsNull: false },
      rows: () => over<Cell[]>([]),
    } satisfies Dataset;
  }
  const items = list;
  return fromObjects(
    { ...loaded, table: path === "" ? undefined : path },
    items.slice(0, config.sampleRows),
    () => over(items),
  );
}

/** Opens a CSV/TSV, JSON, JSON Lines or SQLite file in the workspace as rows under a schema. */
export async function openDataset(
  workspace: string,
  file: string,
  table: string,
  config: Configuration,
): Promise<Dataset> {
  const found = await locate(workspace, file);
  const format = FORMATS[extname(found.relative).slice(1).toLowerCase()];
  if (!format)
    throw new Refusal(
      `${basename(found.relative)} is not a CSV, TSV, JSON, JSON Lines or SQLite file.`,
    );
  const base = {
    format,
    file: found.relative,
    absolute: found.absolute,
    signature: found.signature,
    table: undefined,
    tables: [] as readonly string[],
    value: undefined,
    hasValue: false,
    note: "",
  } satisfies Omit<Dataset, "schema" | "rows">;
  if (format === "csv") return csvDataset(base, config);
  if (format === "sqlite") return sqliteDataset(base, table, config);
  if (format === "json") return jsonDataset(base, found.size, table, config);
  const sample = await take(lines(found.absolute), config.sampleRows);
  if (sample.length === 0) throw new Refusal(`${found.relative} is empty.`);
  return fromObjects(base, sample, () => lines(found.absolute));
}

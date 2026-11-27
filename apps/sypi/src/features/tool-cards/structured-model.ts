export interface Entry {
  readonly path: string;
  readonly size: number | undefined;
  readonly dir: boolean;
}

/** What a reader-style result says about a file: every part is optional. */
export interface Reading {
  readonly type: string;
  readonly path: string;
  readonly size: number | undefined;
  readonly count: number | undefined;
  readonly summary: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly entries: readonly Entry[];
  readonly meta: readonly (readonly [string, string])[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const shown = (value: unknown): string =>
  typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);

function metaOf(value: unknown): readonly (readonly [string, string])[] {
  if (Array.isArray(value)) {
    return value.flatMap((item): [string, string][] =>
      isObject(item) && typeof item["key"] === "string"
        ? [[item["key"], shown(item["value"])]]
        : [],
    );
  }
  return isObject(value) ? Object.entries(value).map(([key, item]) => [key, shown(item)]) : [];
}

/** The object or list inside a JSON reader's text; `undefined` when it is cut off or only a scalar. */
export function jsonOf(source: string): object | undefined {
  try {
    const value: unknown = JSON.parse(source);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Archives often list only files: add each folder above them once, so the tree shows where a name sits. */
function withParents(entries: readonly Entry[]): readonly Entry[] {
  const seen = new Set(entries.filter((e) => e.dir).map((e) => e.path.replace(/\/+$/u, "")));
  return entries.flatMap((entry) => {
    const parts = entry.path.split("/").filter((part) => part !== "");
    const above: Entry[] = [];
    for (let at = 1; at < parts.length; at++) {
      const path = parts.slice(0, at).join("/");
      if (!seen.has(path)) {
        seen.add(path);
        above.push({ path: `${path}/`, size: undefined, dir: true });
      }
    }
    return [...above, entry];
  });
}

/**
 * The JSON a tool returned, when it is an object or a list; `undefined` for plain text, so the card
 * keeps drawing it as the text it is.
 */
export function parseJsonResult(output: string): unknown {
  const trimmed = output.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/** A result in the reader shape (a `type` or `kind`, with a summary, path, rows or entries), else `undefined`. */
export function readingOf(value: unknown): Reading | undefined {
  if (!isObject(value)) return undefined;
  const type = text(value["type"]) || text(value["kind"]);
  // A bare `{ text, truncated }` (command-style output) reads as its text, not as key/value rows.
  const bareText =
    typeof value["text"] === "string" &&
    Object.keys(value).every((k) => k === "text" || k === "truncated");
  if (type === "" && bareText) {
    return {
      type: "",
      path: "",
      size: undefined,
      count: undefined,
      summary: "",
      text: text(value["text"]),
      truncated: value["truncated"] === true,
      columns: [],
      rows: [],
      entries: [],
      meta: [],
    };
  }
  const known = ["summary", "path", "rows", "entries", "columns"].some((key) => key in value);
  if (type === "" || !known) return undefined;
  const rows = Array.isArray(value["rows"])
    ? value["rows"].map((row) => (Array.isArray(row) ? row.map(shown) : [shown(row)]))
    : [];
  const entries = Array.isArray(value["entries"])
    ? value["entries"].flatMap((item): Entry[] =>
        isObject(item) && typeof item["path"] === "string"
          ? [{ path: item["path"], size: num(item["size"]), dir: item["dir"] === true }]
          : [],
      )
    : [];
  return {
    type,
    path: text(value["path"]),
    size: num(value["size"]),
    count: num(value["count"]),
    summary: text(value["summary"]),
    text: text(value["text"]),
    truncated: value["truncated"] === true,
    columns: Array.isArray(value["columns"]) ? value["columns"].map(shown) : [],
    rows,
    entries: withParents(entries),
    meta: metaOf(value["meta"] ?? value["metadata"]),
  };
}

/** One entry as the tree draws it: the name indented by how deep it sits, directories with a slash. */
export function treeRow(entry: Entry): { readonly depth: number; readonly name: string } {
  const parts = entry.path.split("/").filter((part) => part !== "");
  const name = parts.at(-1) ?? entry.path;
  return { depth: Math.max(0, parts.length - 1), name: entry.dir ? `${name}/` : name };
}

/** Whether `value` is a list of flat objects that share their keys, which reads as a table. */
export function tableOfObjects(
  value: unknown,
):
  | { readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | undefined {
  if (!Array.isArray(value) || value.length < 2 || !value.every(isObject)) return undefined;
  const columns = Object.keys(value[0] ?? {});
  const flat = value.every(
    (item) =>
      Object.keys(item).length === columns.length &&
      columns.every((key) => key in item && (typeof item[key] !== "object" || item[key] === null)),
  );
  return columns.length === 0 || !flat
    ? undefined
    : { columns, rows: value.map((item) => columns.map((key) => shown(item[key]))) };
}

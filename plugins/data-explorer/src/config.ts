export const DELIMITERS = ["auto", "comma", "tab", "semicolon", "pipe"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Rows on a page of the table. */
  readonly pageRows: number;
  /** Columns the table shows at once; the column buttons move the window. */
  readonly maxColumns: number;
  readonly cellChars: number;
  /** Rows read to name the columns and infer their types. */
  readonly sampleRows: number;
  /** Rows one pass reads, at most; a longer file is cut there and says so. */
  readonly maxScanRows: number;
  /** Distinct values kept per column for the counts and top values. */
  readonly distinctCap: number;
  readonly topValues: number;
  /** Rows a sorted view can reach (the sort keeps only this many in memory). */
  readonly sortWindow: number;
  /** Largest JSON file loaded whole for the tree and record paths. */
  readonly maxJsonKiB: number;
  readonly treeRows: number;
  readonly delimiter: Delimiter;
  readonly header: boolean;
  readonly caseSensitive: boolean;
  readonly showTypes: boolean;
  readonly exportMaxRows: number;
  /** The most one export writes; it is written in `exportChunkKiB` pieces, each one approved. */
  readonly exportMaxKiB: number;
  readonly exportChunkKiB: number;
  /** Folder (inside the workspace) exports go to; empty puts them next to the data file. */
  readonly exportDirectory: string;
  readonly extensions: readonly string[];
  readonly maxFiles: number;
  readonly nullText: string;
  readonly ellipsis: string;
  readonly ascText: string;
  readonly descText: string;
  readonly filterLabel: string;
  readonly sortLabel: string;
  readonly noSortText: string;
  readonly fileLabel: string;
  readonly tableLabel: string;
  readonly tablePickLabel: string;
  readonly columnsLabel: string;
  readonly treeLabel: string;
  readonly queryLabel: string;
  readonly exportCsvLabel: string;
  readonly exportJsonLabel: string;
  readonly prevLabel: string;
  readonly nextLabel: string;
  readonly prevColumnsLabel: string;
  readonly nextColumnsLabel: string;
  readonly upLabel: string;
  readonly openLabel: string;
  readonly useAsTableLabel: string;
  readonly detailsLabel: string;
  /** Rows the model's `data.query` returns at most. */
  readonly toolRows: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  pageRows: 20,
  maxColumns: 8,
  cellChars: 32,
  sampleRows: 1000,
  maxScanRows: 1_000_000,
  distinctCap: 1000,
  topValues: 5,
  sortWindow: 5000,
  maxJsonKiB: 4096,
  treeRows: 15,
  delimiter: "auto",
  header: true,
  caseSensitive: false,
  showTypes: true,
  exportMaxRows: 5000,
  exportMaxKiB: 96,
  exportChunkKiB: 12,
  exportDirectory: "",
  extensions: ["csv", "tsv", "json", "jsonl", "ndjson", "sqlite", "sqlite3", "db"],
  maxFiles: 40,
  nullText: "∅",
  ellipsis: "…",
  ascText: "ascending",
  descText: "descending",
  filterLabel: "Filter (age > 30 and name ~ ann, or any text)",
  sortLabel: "Sort by",
  noSortText: "(file order)",
  fileLabel: "Open a data file",
  tableLabel: "Table",
  tablePickLabel: "Database table",
  columnsLabel: "Columns",
  treeLabel: "Tree",
  queryLabel: "Path query ($.items[*].name)",
  exportCsvLabel: "Export CSV",
  exportJsonLabel: "Export JSON",
  prevLabel: "Previous rows",
  nextLabel: "Next rows",
  prevColumnsLabel: "Earlier columns",
  nextColumnsLabel: "More columns",
  upLabel: "Up one level",
  openLabel: "Open child",
  useAsTableLabel: "Use as table",
  detailsLabel: "Column details",
  toolRows: 50,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  pageRows: [1, 100],
  maxColumns: [1, 16],
  cellChars: [8, 200],
  sampleRows: [10, 100000],
  maxScanRows: [1000, 10_000_000],
  distinctCap: [10, 100000],
  topValues: [1, 20],
  sortWindow: [20, 50000],
  maxJsonKiB: [1, 65536],
  treeRows: [3, 30],
  exportMaxRows: [1, 100000],
  exportMaxKiB: [1, 1024],
  exportChunkKiB: [1, 16],
  maxFiles: [5, 100],
  toolRows: [5, 100],
};
const FLAGS = ["enabled", "header", "caseSensitive", "showTypes"] as const;
const TEXTS: Readonly<Record<string, number>> = {
  nullText: 8,
  ellipsis: 4,
  ascText: 24,
  descText: 24,
  filterLabel: 80,
  sortLabel: 32,
  noSortText: 32,
  fileLabel: 48,
  tableLabel: 32,
  tablePickLabel: 48,
  columnsLabel: 32,
  treeLabel: 32,
  queryLabel: 80,
  exportCsvLabel: 32,
  exportJsonLabel: 32,
  prevLabel: 32,
  nextLabel: 32,
  prevColumnsLabel: 32,
  nextColumnsLabel: 32,
  upLabel: 32,
  openLabel: 32,
  useAsTableLabel: 32,
  detailsLabel: 32,
};

const fail = (why: string) => new Error(`Invalid data-explorer configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    "delimiter",
    "exportDirectory",
    "extensions",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const [key, max] of Object.entries(TEXTS)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given === "" || given.length > max)
      throw fail(`${key} must be text of 1 to ${max} characters`);
    out[key] = given;
  }
  const { delimiter, exportDirectory, extensions } = input;
  if (delimiter !== undefined) {
    if (typeof delimiter !== "string" || !(DELIMITERS as readonly string[]).includes(delimiter))
      throw fail(`delimiter must be one of ${DELIMITERS.join(", ")}`);
    out["delimiter"] = delimiter;
  }
  if (exportDirectory !== undefined) {
    if (
      typeof exportDirectory !== "string" ||
      exportDirectory.length > 200 ||
      exportDirectory.startsWith("/") ||
      exportDirectory.split(/[\\/]/u).includes("..")
    )
      throw fail("exportDirectory must be a folder inside the workspace");
    out["exportDirectory"] = exportDirectory;
  }
  if (extensions !== undefined) {
    if (
      !Array.isArray(extensions) ||
      extensions.length === 0 ||
      extensions.length > 16 ||
      extensions.some((item) => typeof item !== "string" || !/^[a-z0-9]{1,10}$/u.test(item))
    )
      throw fail("extensions must be a list of up to 16 lower-case extensions");
    out["extensions"] = extensions;
  }
  return out as unknown as Configuration;
}

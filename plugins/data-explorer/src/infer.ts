/** What a source hands over for one cell. Text sources (CSV) give strings; JSON and SQLite give typed values. */
export type Cell = string | number | boolean | null;
export type Kind = "integer" | "number" | "boolean" | "date" | "string";

export class Refusal extends Error {}

const INTEGER = /^[-+]?\d+$/u;
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/u;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[-+]\d{2}:?\d{2})?)?$/u;
const BOOLEAN = /^(?:true|false)$/iu;

/** The kind one value is, or `undefined` for a null (an empty text counts as null for text sources). */
export function kindOf(value: Cell, emptyIsNull: boolean): Kind | undefined {
  if (value === null || (emptyIsNull && value === "")) return undefined;
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (INTEGER.test(value) && Number.isSafeInteger(Number(value))) return "integer";
  if (NUMBER.test(value) && Number.isFinite(Number(value))) return "number";
  if (BOOLEAN.test(value)) return "boolean";
  if (DATE.test(value) && !Number.isNaN(Date.parse(value))) return "date";
  return "string";
}

/** What a column holds when it holds both kinds. */
function unify(a: Kind, b: Kind): Kind {
  if (a === b) return a;
  if ((a === "integer" && b === "number") || (a === "number" && b === "integer")) return "number";
  return "string";
}

/** The type of each column from a sample of rows; a column with no value at all is a string. */
export function inferKinds(
  rows: readonly (readonly Cell[])[],
  width: number,
  emptyIsNull: boolean,
) {
  const kinds: (Kind | undefined)[] = Array.from({ length: width }, () => undefined);
  for (const row of rows)
    for (let c = 0; c < width; c++) {
      const kind = kindOf(row[c] ?? null, emptyIsNull);
      if (kind) kinds[c] = kinds[c] ? unify(kinds[c] as Kind, kind) : kind;
    }
  return kinds.map((kind): Kind => kind ?? "string");
}

export const isNull = (value: Cell | undefined, emptyIsNull: boolean) =>
  value === null || value === undefined || (emptyIsNull && value === "");

/** A cell as the number, instant (ms) or text its column's kind compares by. */
export function comparable(value: Cell, kind: Kind): number | string {
  if (kind === "integer" || kind === "number") return Number(value);
  if (kind === "date") return Date.parse(String(value));
  if (kind === "boolean") return String(value).toLowerCase() === "true" ? 1 : 0;
  return String(value);
}

/** A cell as the typed value an export writes: numbers and booleans are not quoted text. */
export function typed(value: Cell, kind: Kind, emptyIsNull: boolean): Cell {
  if (isNull(value, emptyIsNull)) return null;
  if (kind === "integer" || kind === "number") return Number(value);
  if (kind === "boolean") return comparable(value as Cell, kind) === 1;
  return String(value);
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
/** Orders two non-null cells of one kind. */
export function compareCells(a: Cell, b: Cell, kind: Kind): number {
  const x = comparable(a, kind);
  const y = comparable(b, kind);
  if (typeof x === "number" && typeof y === "number") {
    if (Number.isNaN(x) || Number.isNaN(y)) return Number.isNaN(x) ? (Number.isNaN(y) ? 0 : 1) : -1;
    return x - y;
  }
  return collator.compare(String(x), String(y));
}

export interface ColumnStats {
  count: number;
  nulls: number;
  min: Cell;
  max: Cell;
  /** Distinct values counted, or the cap when `capped`. */
  distinct: number;
  capped: boolean;
  top: { value: string; count: number }[];
}

/** Collects the statistics of every column in one pass. */
export class StatsPass {
  private readonly stats: ColumnStats[];
  private readonly counts: Map<string, number>[];

  constructor(
    private readonly kinds: readonly Kind[],
    private readonly emptyIsNull: boolean,
    private readonly cap: number,
    private readonly top: number,
  ) {
    this.stats = kinds.map(() => ({
      count: 0,
      nulls: 0,
      min: null,
      max: null,
      distinct: 0,
      capped: false,
      top: [],
    }));
    this.counts = kinds.map(() => new Map());
  }

  add(row: readonly Cell[]) {
    for (let c = 0; c < this.kinds.length; c++) {
      const stat = this.stats[c] as ColumnStats;
      const value = row[c] ?? null;
      stat.count++;
      if (isNull(value, this.emptyIsNull)) {
        stat.nulls++;
        continue;
      }
      const kind = this.kinds[c] as Kind;
      if (stat.min === null || compareCells(value, stat.min, kind) < 0) stat.min = value;
      if (stat.max === null || compareCells(value, stat.max, kind) > 0) stat.max = value;
      const counts = this.counts[c] as Map<string, number>;
      const key = String(value);
      const seen = counts.get(key);
      if (seen !== undefined) counts.set(key, seen + 1);
      else if (counts.size < this.cap) counts.set(key, 1);
      else stat.capped = true;
    }
  }

  finish(): ColumnStats[] {
    return this.stats.map((stat, c) => {
      const counts = this.counts[c] as Map<string, number>;
      const top = [...counts]
        .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, this.top)
        .map(([value, count]) => ({ value, count }));
      return { ...stat, distinct: counts.size, top };
    });
  }
}

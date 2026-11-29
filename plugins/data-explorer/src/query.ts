import type { Configuration } from "./config.ts";
import type { Dataset } from "./dataset.ts";
import { compileFilter } from "./filter.ts";
import { compareCells, isNull, StatsPass, type Cell, type ColumnStats } from "./infer.ts";

export interface Sort {
  readonly column: number;
  readonly descending: boolean;
}

export interface Ask {
  readonly filter: string;
  readonly sort?: Sort | undefined;
  readonly offset: number;
  readonly limit: number;
}

export interface Answer {
  /** Rows that matched, among those scanned. */
  readonly matches: number;
  readonly scanned: number;
  readonly rows: Cell[][];
  /** The scan stopped at `maxScanRows`. */
  readonly cut: boolean;
  /** The sorted window ended before the page asked for: later rows are not reachable. */
  readonly windowEnded: boolean;
}

/**
 * Streams the rows, counts the ones that match the filter and keeps only the requested page; with
 * a sort, a window of the first `offset + limit` rows in order (at most `sortWindow`).
 */
export async function run(data: Dataset, ask: Ask, config: Configuration): Promise<Answer> {
  const { schema } = data;
  const matcher = compileFilter(ask.filter, schema, config.caseSensitive);
  const want = ask.offset + ask.limit;
  const window = Math.min(want, config.sortWindow);
  const { sort } = ask;
  const kept: { row: Cell[]; at: number }[] = [];
  const order = (a: { row: Cell[]; at: number }, b: { row: Cell[]; at: number }) => {
    if (!sort) return a.at - b.at;
    const x = a.row[sort.column] ?? null;
    const y = b.row[sort.column] ?? null;
    const nx = isNull(x, schema.emptyIsNull);
    const ny = isNull(y, schema.emptyIsNull);
    if (nx || ny) return nx === ny ? a.at - b.at : nx ? 1 : -1; // nulls last either way
    const by = compareCells(x, y, schema.kinds[sort.column] ?? "string");
    return by === 0 ? a.at - b.at : sort.descending ? -by : by;
  };
  let matches = 0;
  let scanned = 0;
  let cut = false;
  for await (const row of data.rows()) {
    if (scanned >= config.maxScanRows) {
      cut = true;
      break;
    }
    scanned++;
    if (!matcher(row)) continue;
    const entry = { row, at: matches++ };
    if (!sort) {
      if (entry.at >= ask.offset && entry.at < want) kept.push(entry);
      continue;
    }
    if (kept.length === window && order(entry, kept[kept.length - 1] as typeof entry) >= 0)
      continue;
    let lo = 0;
    let hi = kept.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order(kept[mid] as typeof entry, entry) <= 0) lo = mid + 1;
      else hi = mid;
    }
    kept.splice(lo, 0, entry);
    if (kept.length > window) kept.pop();
  }
  const page = sort ? kept.slice(ask.offset, want) : kept;
  return {
    matches,
    scanned,
    rows: page.map((entry) => entry.row),
    cut,
    windowEnded: sort !== undefined && want > window && matches > window,
  };
}

export interface Statistics {
  readonly rows: number;
  readonly cut: boolean;
  readonly columns: ColumnStats[];
}

/** Per-column statistics over the first `maxScanRows` rows. */
export async function statistics(data: Dataset, config: Configuration): Promise<Statistics> {
  const pass = new StatsPass(
    data.schema.kinds,
    data.schema.emptyIsNull,
    config.distinctCap,
    config.topValues,
  );
  let rows = 0;
  let cut = false;
  for await (const row of data.rows()) {
    if (rows >= config.maxScanRows) {
      cut = true;
      break;
    }
    rows++;
    pass.add(row);
  }
  return { rows, cut, columns: pass.finish() as ColumnStats[] };
}

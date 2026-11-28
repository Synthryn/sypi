import type { Result } from "./parse.ts";

export type Status = "slower" | "faster" | "same" | "new" | "removed";

/** A benchmark of the current run set against the same one of a baseline. */
export interface Row {
  readonly name: string;
  readonly current?: Result;
  readonly base?: Result;
  /** Percent change of the mean time: positive is slower. */
  readonly change?: number;
  readonly status: Status;
}

const RANK: Readonly<Record<Status, number>> = {
  slower: 0,
  faster: 1,
  new: 2,
  removed: 2,
  same: 3,
};

/** Rows with the regressions first (biggest first), then improvements, new and removed, then the rest; `threshold` percent decides slower and faster. */
export function compare(
  current: readonly Result[],
  base: readonly Result[],
  threshold: number,
): Row[] {
  const before = new Map(base.map((result) => [result.name, result]));
  const rows: Row[] = current.map((now) => {
    const was = before.get(now.name);
    before.delete(now.name);
    if (!was) return { name: now.name, current: now, status: "new" };
    const change = ((now.meanNs - was.meanNs) / was.meanNs) * 100;
    const status = change > threshold ? "slower" : change < -threshold ? "faster" : "same";
    return { name: now.name, current: now, base: was, change, status };
  });
  for (const was of before.values()) rows.push({ name: was.name, base: was, status: "removed" });
  return rows.toSorted(
    (a, b) => RANK[a.status] - RANK[b.status] || Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0),
  );
}

/** Time of an iteration with three significant digits: `1.23 µs`. */
export function time(ns: number): string {
  const [scale, unit] =
    ns < 1e3 ? [1, "ns"] : ns < 1e6 ? [1e3, "µs"] : ns < 1e9 ? [1e6, "ms"] : [1e9, "s"];
  const value = ns / (scale as number);
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

/** Iterations a second of a benchmark with this mean time: `1.23M`. */
export function ops(ns: number): string {
  const rate = 1e9 / ns;
  const [scale, suffix] =
    rate >= 1e9 ? [1e9, "G"] : rate >= 1e6 ? [1e6, "M"] : rate >= 1e3 ? [1e3, "k"] : [1, ""];
  const value = rate / (scale as number);
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)}${suffix}`;
}

export const percent = (change: number) => `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`;

const LABEL: Readonly<Record<Status, string>> = {
  slower: "▲ slower",
  faster: "▼ faster",
  same: "same",
  new: "new",
  removed: "removed",
};

export const COLUMNS = ["Benchmark", "Mean", "StdDev", "ops/s"] as const;
export const COMPARED = [...COLUMNS, "Baseline", "Change", "Status"] as const;

/** Table rows of strings: the plain run, or the run set against a baseline when `rows` came from `compare`. */
export function plainRows(results: readonly Result[]): string[][] {
  return results.map((r) => [
    r.name,
    time(r.meanNs),
    r.stddevNs === undefined ? "-" : time(r.stddevNs),
    ops(r.meanNs),
  ]);
}

export function comparedRows(rows: readonly Row[]): string[][] {
  return rows.map((row) => {
    const now = row.current;
    return [
      row.name,
      now ? time(now.meanNs) : "-",
      now?.stddevNs === undefined ? "-" : time(now.stddevNs),
      now ? ops(now.meanNs) : "-",
      row.base ? time(row.base.meanNs) : "-",
      row.change === undefined ? "-" : percent(row.change),
      LABEL[row.status],
    ];
  });
}

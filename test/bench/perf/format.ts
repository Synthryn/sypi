/**
 * test/bench/perf/format — stats + table rendering shared by every perf
 * micro-benchmark (T-356). Mirrors `test/bench/report.ts`'s honesty rule (no
 * fabricated numbers) but reports median/mean/stdev over N real samples
 * instead of a single run, since these benchmarks are in-process wall-clock
 * timings meant to be compared before/after across the perf epic.
 */

export interface Stats {
  readonly n: number;
  readonly median: number;
  readonly mean: number;
  readonly stdev: number;
  readonly min: number;
  readonly max: number;
}

/** Summarize a sample set (already in the unit the caller wants reported). */
export function summarize(samples: readonly number[]): Stats {
  if (samples.length === 0) throw new Error("summarize: no samples");
  const sorted = [...samples].toSorted((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const midLo = sorted[mid - 1] ?? sorted[mid] ?? 0;
  const midHi = sorted[mid] ?? midLo;
  const median = n % 2 === 0 ? (midLo + midHi) / 2 : midHi;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const variance = sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return {
    n,
    median,
    mean,
    stdev: Math.sqrt(variance),
    min: sorted[0] ?? 0,
    max: sorted[n - 1] ?? 0,
  };
}

export interface BenchRow {
  readonly label: string;
  readonly unit: string;
  readonly stats: Stats;
  readonly note?: string;
}

function fmt(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3);
}

/** A GitHub-flavoured markdown table, one row per labeled benchmark. */
export function toMarkdownTable(rows: readonly BenchRow[]): string {
  const header = "| Benchmark | Unit | N | Median | Mean | Stdev | Min | Max | Note |";
  const rule = "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |";
  const body = rows.map((r) => {
    const s = r.stats;
    return `| ${r.label} | ${r.unit} | ${s.n} | ${fmt(s.median)} | ${fmt(s.mean)} | ${fmt(s.stdev)} | ${fmt(s.min)} | ${fmt(s.max)} | ${r.note ?? ""} |`;
  });
  return [header, rule, ...body].join("\n");
}

/** Pretty-printed JSON of the same rows, for a machine-readable run log. */
export function toJson(rows: readonly BenchRow[]): string {
  return JSON.stringify(rows, null, 2);
}

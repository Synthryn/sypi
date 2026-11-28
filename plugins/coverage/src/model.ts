/** A refusal before anything ran; it reaches the model as a result, not a failure. */
export class Refusal extends Error {}

export interface Stats {
  total: number;
  covered: number;
}
export const zero = (): Stats => ({ total: 0, covered: 0 });

export const FORMATS = [
  "lcov",
  "cobertura",
  "istanbul",
  "istanbul-summary",
  "go",
  "coveragepy",
] as const;
export type Format = (typeof FORMATS)[number];

export interface FileCoverage {
  /** Workspace-relative where the file could be found, else as the report names it. */
  readonly path: string;
  /** Instrumented line to its hit count; empty when the report holds totals only. */
  readonly lines: ReadonlyMap<number, number>;
  readonly line: Stats;
  readonly branch: Stats;
  readonly fn: Stats;
}

export interface Report {
  readonly format: Format;
  readonly files: readonly FileCoverage[];
}

/** What one file collects while a report is read; the same file named twice merges. */
export class Acc {
  readonly lines = new Map<number, number>();
  readonly branch = zero();
  readonly fn = zero();
  hit(line: number, hits: number) {
    this.lines.set(line, (this.lines.get(line) ?? 0) + hits);
  }
  peak(line: number, hits: number) {
    this.lines.set(line, Math.max(this.lines.get(line) ?? 0, hits));
  }
}

export class Files {
  private readonly byPath = new Map<string, Acc>();
  constructor(private readonly resolve: (name: string) => string) {}
  at(name: string): Acc {
    const path = this.resolve(name);
    let found = this.byPath.get(path);
    if (!found) {
      found = new Acc();
      this.byPath.set(path, found);
    }
    return found;
  }
  done(): FileCoverage[] {
    return [...this.byPath].map(([path, acc]) => {
      const line = zero();
      for (const hits of acc.lines.values()) {
        line.total++;
        if (hits > 0) line.covered++;
      }
      return { path, lines: acc.lines, line, branch: acc.branch, fn: acc.fn };
    });
  }
}

export function totals(files: readonly FileCoverage[]): { line: Stats; branch: Stats; fn: Stats } {
  const sum = { line: zero(), branch: zero(), fn: zero() };
  for (const file of files)
    for (const key of ["line", "branch", "fn"] as const) {
      sum[key].total += file[key].total;
      sum[key].covered += file[key].covered;
    }
  return sum;
}

/** Whether the report says which lines are uncovered, not only how many. */
export const hasLines = (file: FileCoverage): boolean => file.lines.size > 0;

/** Percent with one decimal as text (the host takes integers only); `n/a` when nothing is measured. */
export const percent = (stats: Stats): string =>
  stats.total === 0 ? "n/a" : (Math.round((stats.covered * 1000) / stats.total) / 10).toFixed(1);

/**
 * The runs of lines in `wanted` that no other instrumented line interrupts: lines the report does not
 * instrument (blanks, comments) sit inside a run instead of splitting it.
 */
export function runs(file: FileCoverage, wanted: ReadonlySet<number>): [number, number][] {
  const out: [number, number][] = [];
  let open: [number, number] | undefined;
  for (const line of [...file.lines.keys()].toSorted((a, b) => a - b)) {
    if (wanted.has(line)) {
      if (open) open[1] = line;
      else {
        open = [line, line];
        out.push(open);
      }
    } else open = undefined;
  }
  return out;
}

export const uncoveredSet = (file: FileCoverage): Set<number> =>
  new Set([...file.lines].flatMap(([line, hits]) => (hits === 0 ? [line] : [])));

export const rangeText = (ranges: readonly [number, number][]): string =>
  ranges.map(([from, to]) => (from === to ? String(from) : `${from}-${to}`)).join(", ");

export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;

import type { Entry, Report } from "./analyze.ts";
import type { Configuration } from "./config.ts";
import type { Fn } from "./functions.ts";
import { LANGUAGES } from "./languages.ts";

export type Tone = "success" | "warning" | "danger";

/** How worrying a complexity is under the settings. */
export const toneOf = (complexity: number, config: Configuration): Tone =>
  complexity >= config.dangerAt ? "danger" : complexity >= config.warnAt ? "warning" : "success";

const byPath = (a: { path: string }, b: { path: string }) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

export interface LanguageRow {
  readonly id: string;
  readonly name: string;
  readonly files: number;
  readonly code: number;
  readonly comment: number;
  readonly blank: number;
  readonly functions: number;
  readonly peak: number;
}

/** Lines by language, the largest first. */
export function languageRows(report: Report): LanguageRow[] {
  const rows = new Map<string, { -readonly [K in keyof LanguageRow]: LanguageRow[K] }>();
  for (const entry of report.entries) {
    let row = rows.get(entry.language);
    if (row === undefined) {
      const name = LANGUAGES.find((language) => language.id === entry.language)?.name;
      row = {
        id: entry.language,
        name: name ?? entry.language,
        files: 0,
        code: 0,
        comment: 0,
        blank: 0,
        functions: 0,
        peak: 0,
      };
      rows.set(entry.language, row);
    }
    row.files += 1;
    row.code += entry.code;
    row.comment += entry.comment;
    row.blank += entry.blank;
    row.functions += entry.functions.length;
    row.peak = Math.max(row.peak, entry.peak);
  }
  return [...rows.values()].toSorted((a, b) => b.code - a.code || (a.id < b.id ? -1 : 1));
}

/** Files that are both complex and changed, the hottest first. */
export const hotspots = (report: Report): Entry[] =>
  report.entries
    .filter((entry) => entry.score > 0)
    .toSorted((a, b) => b.score - a.score || byPath(a, b));

/** Files changed in the window, the most commits first. */
export const churned = (report: Report): Entry[] =>
  report.entries
    .filter((entry) => entry.commits > 0)
    .toSorted((a, b) => b.commits - a.commits || b.changed - a.changed || byPath(a, b));

export interface Located {
  readonly path: string;
  readonly fn: Fn;
}

/** Every function, the most complex first. */
export const complexFunctions = (report: Report): Located[] =>
  report.entries
    .flatMap((entry) => entry.functions.map((fn) => ({ path: entry.path, fn })))
    .toSorted((a, b) => b.fn.complexity - a.fn.complexity || byPath(a, b) || a.fn.line - b.fn.line);

/** One file's functions, the most complex first. */
export const worstFirst = (entry: Entry): Fn[] =>
  entry.functions.toSorted((a, b) => b.complexity - a.complexity || a.line - b.line);

export interface Totals {
  readonly files: number;
  readonly code: number;
  readonly comment: number;
  readonly blank: number;
  readonly functions: number;
  readonly peak: number;
}

export function totals(report: Report): Totals {
  const sum = {
    files: report.entries.length,
    code: 0,
    comment: 0,
    blank: 0,
    functions: 0,
    peak: 0,
  };
  for (const entry of report.entries) {
    sum.code += entry.code;
    sum.comment += entry.comment;
    sum.blank += entry.blank;
    sum.functions += entry.functions.length;
    sum.peak = Math.max(sum.peak, entry.peak);
  }
  return sum;
}

/** The report restricted to one language. */
export const only = (report: Report, language: string | undefined): Report =>
  language === undefined
    ? report
    : { ...report, entries: report.entries.filter((entry) => entry.language === language) };

/** The file a person typed: a path, or the end of a unique one. */
export function find(
  report: Report,
  name: string,
): { entry: Entry | undefined; candidates: string[] } {
  const exact = report.entries.find((entry) => entry.path === name);
  if (exact) return { entry: exact, candidates: [] };
  const ends = report.entries.filter((entry) => entry.path.endsWith(`/${name}`));
  if (ends.length === 1) return { entry: ends[0], candidates: [] };
  const near = ends.length > 0 ? ends : report.entries.filter((entry) => entry.path.includes(name));
  return { entry: undefined, candidates: near.slice(0, 5).map((entry) => entry.path) };
}

/** The file the panel shows when none is chosen: the hottest, else the most complex, else the largest. */
export function defaultFile(report: Report): Entry | undefined {
  return (
    hotspots(report)[0] ??
    report.entries
      .filter((entry) => entry.peak > 0)
      .toSorted((a, b) => b.peak - a.peak || byPath(a, b))[0] ??
    report.entries.toSorted((a, b) => b.code - a.code || byPath(a, b))[0]
  );
}

export const percent = (part: number, whole: number): string =>
  whole === 0 ? "0%" : `${Math.round((part * 100) / whole)}%`;

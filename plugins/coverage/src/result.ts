import type { Configuration, Sort } from "./config.ts";
import type { DiffCoverage } from "./diff.ts";
import { hasLines, percent, rangeText, type FileCoverage, type Stats } from "./model.ts";
import { SORT_TITLES, missedOf, snippet, sorted, uncovered, type Loaded } from "./report.ts";
import { clip, plural } from "@synthryn/sypi/sdk/host";

/** What both tools return, flat so the output schema can bound every part. */
export interface Result {
  readonly type: string;
  readonly status: "ok" | "refused";
  readonly summary: string;
  /** Workspace path of the report that was read. */
  readonly report: string;
  readonly format: string;
  readonly percent: string;
  readonly linesTotal: number;
  readonly linesCovered: number;
  readonly branchesTotal: number;
  readonly branchesCovered: number;
  readonly functionsTotal: number;
  readonly functionsCovered: number;
  readonly files: number;
  readonly columns: string[];
  readonly rows: string[][];
  /** Uncovered line ranges of one file, such as `4-9`. */
  readonly ranges: string[];
  readonly diffBase: string;
  readonly diffPercent: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly refused: boolean;
}

export const blank = (over: Partial<Result>): Result => {
  const full: Result = {
    type: "coverage",
    status: "ok",
    summary: "",
    text: "",
    report: "",
    format: "",
    percent: "",
    linesTotal: 0,
    linesCovered: 0,
    branchesTotal: 0,
    branchesCovered: 0,
    functionsTotal: 0,
    functionsCovered: 0,
    files: 0,
    columns: [],
    rows: [],
    ranges: [],
    diffBase: "",
    diffPercent: "",
    truncated: false,
    refused: false,
    ...over,
  };
  return { ...full, text: clip(full.text, 65000), summary: clip(full.summary, 512) };
};

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to it
 * only as "denied by policy", so the reason travels in an ordinary result instead.
 */
export const refusal = (reason: string): Result =>
  blank({ type: "refused", status: "refused", summary: reason, text: reason, refused: true });

const cell = (value: string) => clip(value.replaceAll(/\s+/gu, " "), 200);
const figure = (stats: Stats) => `${percent(stats)}% (${stats.covered}/${stats.total})`;

/** `figure` for a measure that may be absent from the report. */
export const maybe = (name: string, stats: Stats): string =>
  stats.total === 0 ? "" : `; ${name} ${figure(stats)}`;

export function fileLine(file: FileCoverage): string {
  const where = uncovered(file);
  return `${file.path}  ${figure(file.line)}${where.known && where.text !== "" ? `  uncovered ${where.text}` : ""}`;
}

export function diffText(diff: DiffCoverage, limit: number): string {
  const head = `Diff coverage against ${diff.base}: ${diff.total.total === 0 ? "no changed line is measured" : `${figure(diff.total)} of the changed lines ran`}`;
  const files = diff.files
    .filter((file) => file.stats.covered < file.stats.total)
    .toSorted((a, b) => b.stats.total - b.stats.covered - (a.stats.total - a.stats.covered))
    .slice(0, limit)
    .map((file) => `  ${file.path}  ${figure(file.stats)}  uncovered ${rangeText(file.ranges)}`);
  const none =
    diff.unmeasured.length === 0
      ? []
      : [
          `Changed files the report does not list: ${diff.unmeasured.slice(0, 12).join(", ")}${diff.unmeasured.length > 12 ? ", ..." : ""}`,
        ];
  return [head, ...files, ...none].join("\n");
}

export interface Shown {
  readonly sort: Sort;
  readonly limit: number;
  /** The diff coverage, or why there is none (empty: not asked for). */
  readonly diff: DiffCoverage | string;
}

/** `coverage.report`: totals, the least covered files, and diff coverage. */
export function reportResult(loaded: Loaded, config: Configuration, shown: Shown): Result {
  const { line, branch, fn } = loaded.totals;
  const files = sorted(loaded.report.files, shown.sort);
  const list = files
    .filter((file) => missedOf(file) > 0 || shown.sort === "path")
    .slice(0, shown.limit);
  const head = `Line coverage ${figure(line)}${maybe("branches", branch)}${maybe("functions", fn)} in ${plural(files.length, "file")} (${loaded.path}, ${loaded.report.format}).`;
  const diff = shown.diff;
  const body = [
    head,
    list.length === 0 ? "Every measured line ran." : `Files, ${SORT_TITLES[shown.sort]}:`,
    ...list.map(fileLine),
    ...(files.length > list.length && list.length > 0
      ? [`... ${files.length - list.length} more files`]
      : []),
    ...(typeof diff === "string" ? (diff === "" ? [] : [diff]) : [diffText(diff, shown.limit)]),
  ].join("\n");
  const text =
    body.length > config.outputBytes ? `${body.slice(0, config.outputBytes - 1)}…` : body;
  const real = typeof diff === "string" ? undefined : diff;
  return blank({
    type: "report",
    summary: head,
    report: loaded.path,
    format: loaded.report.format,
    percent: percent(line),
    linesTotal: line.total,
    linesCovered: line.covered,
    branchesTotal: branch.total,
    branchesCovered: branch.covered,
    functionsTotal: fn.total,
    functionsCovered: fn.covered,
    files: files.length,
    columns: ["file", "lines", "percent", "uncovered"],
    rows: list.map((file) => [
      cell(file.path),
      `${file.line.covered}/${file.line.total}`,
      percent(file.line),
      cell(uncovered(file).text),
    ]),
    diffBase: real?.base ?? "",
    diffPercent: real && real.total.total > 0 ? percent(real.total) : "",
    text,
    truncated: body.length > text.length || files.length > list.length,
  });
}

/** `coverage.uncovered`: the ranges of one file that did not run and the source around them. */
export function uncoveredResult(
  loaded: Loaded,
  file: FileCoverage,
  source: readonly string[] | undefined,
  config: Configuration,
  context: number,
): Result {
  const common = {
    report: loaded.path,
    format: loaded.report.format,
    percent: percent(file.line),
    linesTotal: file.line.total,
    linesCovered: file.line.covered,
    files: 1,
  };
  if (!hasLines(file))
    return blank({
      ...common,
      type: "uncovered",
      summary: `${file.path}: ${figure(file.line)}. This ${loaded.report.format} report holds totals only, so it cannot say which lines did not run; produce lcov, coverage-final.json or similar.`,
    });
  const { ranges, text } = uncovered(file);
  const listed = ranges.slice(0, config.rangeLimit);
  const code = source ? snippet(file, source, listed, config, context, 400) : undefined;
  const note =
    ranges.length === 0
      ? "Every measured line ran."
      : `${plural(missedOf(file), "line")} did not run: ${text.length > 300 ? `${text.slice(0, 299)}…` : text}`;
  const body = [
    `${file.path}: ${figure(file.line)}. ${note}`,
    ...(code ? [code.text] : source ? [] : ["(source not readable in the workspace)"]),
  ].join("\n");
  return blank({
    ...common,
    type: "uncovered",
    summary: `${file.path}: ${figure(file.line)}. ${note}`,
    ranges: listed.map(([from, to]) => (from === to ? String(from) : `${from}-${to}`)),
    text: body.length > config.outputBytes ? `${body.slice(0, config.outputBytes - 1)}…` : body,
    truncated: ranges.length > listed.length || body.length > config.outputBytes,
  });
}

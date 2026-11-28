import type { Entry, Report } from "./analyze.ts";
import type { Configuration } from "./config.ts";
import {
  churned,
  complexFunctions,
  hotspots,
  languageRows,
  percent,
  totals,
  worstFirst,
} from "./rank.ts";

/** What one answer may weigh: the host frame is 64 KiB, the rest is envelope. */
export const TEXT_BUDGET = 52_000;

/** Lines cut from the end until they fit one host frame. */
export function fit(lines: string[]): { text: string; truncated: boolean } {
  let kept = lines;
  let truncated = false;
  while (Buffer.byteLength(JSON.stringify(kept.join("\n"))) > TEXT_BUDGET) {
    kept = kept.slice(0, Math.floor(kept.length * 0.8));
    truncated = true;
  }
  return { text: kept.join("\n"), truncated };
}

const more = (shown: number, all: number) => (all > shown ? [`  +${all - shown} more`] : []);

export const windowNote = (report: Report, config: Configuration): string =>
  report.churn === undefined
    ? "No git history here: files are ranked by complexity alone."
    : `Churn: ${report.churn.commits} commits in the last ${report.churn.days} days, ranked by ${config.churn === "lines" ? "lines changed" : "commits"}.`;

function hotspotLines(report: Report, config: Configuration, limit: number): string[] {
  const all = hotspots(report);
  const basis = config.complexity === "max" ? "worst function" : "summed functions";
  const lines = [
    report.churn === undefined
      ? `Most complex files (${basis}):`
      : `Hotspots: complexity (${basis}) x ${config.churn === "lines" ? "lines changed" : "commits"}:`,
  ];
  if (all.length === 0) lines.push("  none");
  for (const entry of all.slice(0, limit))
    lines.push(
      `  score ${entry.score}  complexity ${config.complexity === "max" ? entry.peak : entry.total}  ${entry.commits} commits  ${entry.changed} lines changed  ${entry.path}`,
    );
  return [...lines, ...more(Math.min(limit, all.length), all.length)];
}

function complexLines(report: Report, limit: number): string[] {
  const all = complexFunctions(report);
  const lines = ["Most complex functions:"];
  if (all.length === 0) lines.push("  none");
  for (const { path, fn } of all.slice(0, limit))
    lines.push(`  ${fn.complexity}  ${fn.name}  ${path}:${fn.line}`);
  return [...lines, ...more(Math.min(limit, all.length), all.length)];
}

function churnLines(report: Report, config: Configuration, limit: number): string[] {
  const all = churned(report);
  const lines = [windowNote(report, config)];
  for (const entry of all.slice(0, limit))
    lines.push(`  ${entry.commits} commits  ${entry.changed} lines changed  ${entry.path}`);
  return [...lines, ...more(Math.min(limit, all.length), all.length)];
}

function languageLines(report: Report, limit: number): string[] {
  const rows = languageRows(report);
  const lines = ["Languages:"];
  for (const row of rows.slice(0, limit))
    lines.push(
      `  ${row.name}: ${row.files} files, ${row.code} code, ${row.comment} comment, ${row.blank} blank, ${row.functions} functions, peak complexity ${row.peak}`,
    );
  return [...lines, ...more(Math.min(limit, rows.length), rows.length)];
}

function headline(report: Report, config: Configuration): string[] {
  const sum = totals(report);
  return [
    `${sum.files} files, ${sum.code} code lines, ${sum.comment} comment lines (${percent(sum.comment, sum.code + sum.comment)} of non-blank), ${sum.blank} blank; ${sum.functions} functions, highest complexity ${sum.peak}${report.capped ? ` (stopped at the first ${config.maxFiles} files)` : ""}${report.skipped > 0 ? `, ${report.skipped} files skipped (unreadable, binary or over ${config.maxFileKiB} KiB)` : ""}`,
    windowNote(report, config),
  ];
}

export type View = "overview" | "hotspots" | "complexity" | "churn" | "languages";
export const VIEWS: readonly View[] = ["overview", "hotspots", "complexity", "churn", "languages"];

export function viewLines(
  view: View,
  report: Report,
  config: Configuration,
  limit: number,
): string[] {
  const head = headline(report, config);
  switch (view) {
    case "hotspots":
      return [...head, ...hotspotLines(report, config, limit)];
    case "complexity":
      return [...head, ...complexLines(report, limit)];
    case "churn":
      return churnLines(report, config, limit);
    case "languages":
      return [...head, ...languageLines(report, limit)];
    case "overview":
      return [
        ...head,
        ...languageLines(report, Math.min(limit, config.languageRows)),
        ...hotspotLines(report, config, Math.min(limit, config.topRows)),
        ...complexLines(report, Math.min(limit, config.topRows)),
      ];
  }
}

/** One file: its lines, its churn and its functions, the most complex first. */
export function fileLines(entry: Entry, report: Report, config: Configuration, limit: number) {
  const lines = [
    `${entry.path} (${entry.language})`,
    `${entry.code} code, ${entry.comment} comment, ${entry.blank} blank lines; ${entry.functions.length} functions, highest complexity ${entry.peak}, total ${entry.total}`,
    report.churn === undefined
      ? "No git history here."
      : `${entry.commits} commits and ${entry.changed} lines changed in the last ${report.churn.days} days; hotspot score ${entry.score}`,
    "Functions, most complex first (complexity, lines, name):",
  ];
  const all = worstFirst(entry);
  if (all.length === 0)
    lines.push("  none measured (this language has no function estimate, or none found)");
  for (const fn of all.slice(0, limit))
    lines.push(
      `  ${fn.complexity}  ${fn.line}-${fn.end}  ${fn.name}${fn.complexity >= config.warnAt ? "  (consider splitting)" : ""}`,
    );
  return [...lines, ...more(Math.min(limit, all.length), all.length)];
}

import type { Report } from "./analyze.ts";
import type { Bar } from "./chart.ts";
import type { Chart, Configuration } from "./config.ts";
import { complexFunctions, hotspots, languageRows, toneOf } from "./rank.ts";

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The bars of one chart: the hottest files, the languages by code lines, or the most complex functions. */
export function series(kind: Chart, report: Report, config: Configuration): Bar[] {
  const colors = { success: config.okColor, warning: config.warnColor, danger: config.dangerColor };
  const rows = config.chartRows;
  if (kind === "languages")
    return languageRows(report)
      .slice(0, rows)
      .map((row) => ({
        label: row.name,
        value: row.code,
        text: `${row.code} lines`,
        color: config.languageColor,
      }));
  if (kind === "complexity")
    return complexFunctions(report)
      .slice(0, rows)
      .map(({ path, fn }) => ({
        label: `${fn.name} (${base(path)})`,
        value: fn.complexity,
        text: String(fn.complexity),
        color: colors[toneOf(fn.complexity, config)],
      }));
  return hotspots(report)
    .slice(0, rows)
    .map((entry) => {
      const complexity = config.complexity === "max" ? entry.peak : entry.total;
      return {
        label: entry.path,
        value: entry.score,
        text: report.churn === undefined ? `cx ${complexity}` : `${entry.score}`,
        color: colors[toneOf(entry.peak, config)],
      };
    });
}

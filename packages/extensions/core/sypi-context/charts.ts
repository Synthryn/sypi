/** Compact visual summaries for the non-composition /tokens board views. */
import type { ThemeColor } from "@synthryn/sypi-coding-agent/extension-api";
import { truncateToWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";

import type { ContextReport } from "./report.ts";
import { fmtCost } from "./routing.ts";
import { fmtTokens } from "./usage.ts";
import type { Fg } from "./view.ts";

const CHART_WIDTH = 56;
const MAX_CHART_SERIES = 4;
const CHART_GLYPHS = ["█", "▓", "▒", "░"] as const;
const CHART_COLORS: readonly ThemeColor[] = ["accent", "mdHeading", "syntaxString", "warning"];
const SPARKLINE_CELLS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

interface ChartDatum {
  label: string;
  value: number;
  formatted: string;
  color?: ThemeColor;
}

interface ShareChart {
  title: string;
  total: string;
  empty: string;
  data: readonly ChartDatum[];
  formatValue: (value: number) => string;
}

type ShareChartView = "spend" | "audit" | "savings" | "metered" | "routing";
type BoardChartView = ShareChartView | "history";

function chartSeries(spec: ShareChart): ChartDatum[] {
  const positive = spec.data.filter((datum) => Number.isFinite(datum.value) && datum.value > 0);
  if (positive.length <= MAX_CHART_SERIES) return positive;
  const visible = positive.slice(0, MAX_CHART_SERIES - 1);
  const other = positive.slice(MAX_CHART_SERIES - 1).reduce((sum, datum) => sum + datum.value, 0);
  return [
    ...visible,
    {
      label: `other (${positive.length - visible.length})`,
      value: other,
      formatted: spec.formatValue(other),
      color: "muted",
    },
  ];
}

/** Give every positive series a visible cell, then distribute the remainder proportionally. */
function chartAllocations(data: readonly ChartDatum[], cells: number): number[] {
  if (data.length === 0) return [];
  if (cells <= data.length) return data.map((_datum, index) => (index < cells ? 1 : 0));
  const total = data.reduce((sum, datum) => sum + datum.value, 0);
  const remaining = cells - data.length;
  const exact = data.map((datum) => (datum.value / total) * remaining);
  const allocated = exact.map((value) => Math.floor(value));
  let leftover = remaining - allocated.reduce((sum, value) => sum + value, 0);
  const remainderOrder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .toSorted((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const slot of remainderOrder) {
    if (leftover === 0) break;
    const current = allocated[slot.index];
    if (current === undefined) continue;
    allocated[slot.index] = current + 1;
    leftover -= 1;
  }
  return allocated.map((value) => value + 1);
}

function renderShareChart(spec: ShareChart, width: number, fg: Fg): string[] {
  const plotWidth = Math.max(1, Math.min(CHART_WIDTH, width - 2));
  const title = fg("muted", `  ${spec.title}`) + fg("dim", ` — ${spec.total}`);
  const series = chartSeries(spec);
  if (series.length === 0) {
    return [title, `  ${fg("dim", "░".repeat(plotWidth))}`, fg("dim", `  ${spec.empty}`)];
  }

  const allocations = chartAllocations(series, plotWidth);
  const ribbon = series
    .map((datum, index) => {
      const glyph = CHART_GLYPHS[index] ?? "█";
      const color = datum.color ?? CHART_COLORS[index] ?? "accent";
      return fg(color, glyph.repeat(allocations[index] ?? 0));
    })
    .join("");
  const labelWidth = Math.max(4, Math.min(18, width - 10));
  const legend = series
    .map((datum, index) => {
      const glyph = CHART_GLYPHS[index] ?? "█";
      const color = datum.color ?? CHART_COLORS[index] ?? "accent";
      const label = truncateToWidth(datum.label, labelWidth, "…");
      return `${fg(color, glyph)} ${label} ${fg("dim", datum.formatted)}`;
    })
    .join(fg("dim", " · "));
  return [
    title,
    `  ${ribbon}`,
    ...wrapTextWithAnsi(legend, Math.max(1, width - 2)).map((line) => `  ${line}`),
  ];
}

export function rowTokens(row: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite?: number;
}): number {
  return row.input + row.output + row.cacheRead + (row.cacheWrite ?? 0);
}

function spendChart(report: ContextReport): ShareChart {
  const costs: ChartDatum[] = [
    ...report.turns.map((row) => ({
      label: `turn ${row.turn}`,
      value: row.cost,
      formatted: fmtCost(row.cost),
    })),
    ...report.subagents.map((row) => ({
      label: row.agent === "" ? "subagent" : row.agent,
      value: row.cost ?? 0,
      formatted: fmtCost(row.cost),
    })),
  ].toSorted((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  const totalCost = costs.reduce((sum, datum) => sum + datum.value, 0);
  const hasUnknownCost = report.subagents.some((row) => row.cost === undefined);
  if (!hasUnknownCost && totalCost > 0) {
    return {
      title: "cost share",
      total: fmtCost(totalCost),
      empty: "no billable spend recorded",
      data: costs,
      formatValue: fmtCost,
    };
  }
  const tokens: ChartDatum[] = [
    ...report.turns.map((row) => ({
      label: `turn ${row.turn}`,
      value: rowTokens(row),
      formatted: fmtTokens(rowTokens(row)),
    })),
    ...report.subagents.map((row) => ({
      label: row.agent === "" ? "subagent" : row.agent,
      value: rowTokens(row),
      formatted: fmtTokens(rowTokens(row)),
    })),
  ].toSorted((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  return {
    title: "token load",
    total: fmtTokens(tokens.reduce((sum, datum) => sum + datum.value, 0)),
    empty: "no spend recorded",
    data: tokens,
    formatValue: fmtTokens,
  };
}

function shareChart(view: ShareChartView, report: ContextReport): ShareChart {
  if (view === "spend") return spendChart(report);
  if (view === "audit") {
    return {
      title: "standing share",
      total: fmtTokens(report.audit.totalTokens),
      empty: "no MCP standing surface",
      data: report.audit.servers.map((row) => ({
        label: row.server,
        value: row.tokens,
        formatted: fmtTokens(row.tokens),
      })),
      formatValue: fmtTokens,
    };
  }
  if (view === "savings") {
    return {
      title: "saved share",
      total: fmtTokens(report.savings.totalTokens),
      empty: "no measured savings yet",
      data: report.savings.sources.map((row) => ({
        label: row.plugin,
        value: row.measured ? row.tokensSaved : 0,
        formatted: fmtTokens(row.tokensSaved),
        color: row.measured ? "success" : "muted",
      })),
      formatValue: fmtTokens,
    };
  }
  if (view === "metered") {
    return {
      title: "cost share",
      total: fmtCost(report.metered.total),
      empty: "all usage is subscription or unmetered",
      data: report.metered.rows.map((row) => ({
        label: `${row.provider}/${row.model}`,
        value: row.cost,
        formatted: fmtCost(row.cost),
        color: "warning",
      })),
      formatValue: fmtCost,
    };
  }

  const traffic = report.routing.rows.reduce(
    (sum, row) => ({
      input: sum.input + row.input,
      output: sum.output + row.output,
      cacheRead: sum.cacheRead + row.cacheRead,
      cacheWrite: sum.cacheWrite + row.cacheWrite,
    }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );
  const data: ChartDatum[] = [
    { label: "input", value: traffic.input, formatted: fmtTokens(traffic.input), color: "accent" },
    {
      label: "output",
      value: traffic.output,
      formatted: fmtTokens(traffic.output),
      color: "syntaxString",
    },
    {
      label: "cache read",
      value: traffic.cacheRead,
      formatted: fmtTokens(traffic.cacheRead),
      color: "mdHeading",
    },
    {
      label: "cache write",
      value: traffic.cacheWrite,
      formatted: fmtTokens(traffic.cacheWrite),
      color: "warning",
    },
  ];
  return {
    title: "traffic mix",
    total: fmtTokens(rowTokens(traffic)),
    empty: "no provider-reported traffic yet",
    data,
    formatValue: fmtTokens,
  };
}

function renderHistoryChart(report: ContextReport, width: number, fg: Fg): string[] {
  const plotWidth = Math.max(1, Math.min(CHART_WIDTH, width - 2));
  const rows = report.history.rows.slice(-plotWidth);
  if (rows.length === 0) {
    return renderShareChart(
      {
        title: "daily volume",
        total: "0 tokens",
        empty: "no saved-session history yet",
        data: [],
        formatValue: fmtTokens,
      },
      width,
      fg,
    );
  }
  const values = rows.map((row) => rowTokens(row));
  const peak = Math.max(...values);
  const sparkline = values
    .map((value, index) => {
      const level =
        peak === 0
          ? 0
          : Math.max(
              0,
              Math.min(
                SPARKLINE_CELLS.length - 1,
                Math.ceil((value / peak) * SPARKLINE_CELLS.length) - 1,
              ),
            );
      const cell = SPARKLINE_CELLS[level] ?? "▁";
      return fg(index === values.length - 1 ? "accent" : "mdHeading", cell);
    })
    .join("");
  const first = rows[0]?.day ?? "";
  const last = rows.at(-1)?.day ?? first;
  const range = first === last ? `${first} · 1 day` : `${first} → ${last} · ${rows.length} days`;
  return [
    fg("muted", "  daily volume") + fg("dim", ` — peak ${fmtTokens(peak)}`),
    `  ${sparkline}`,
    fg("dim", `  ${range}`),
  ];
}

export function boardChart(
  view: BoardChartView,
  report: ContextReport,
  width: number,
  fg: Fg,
): string[] {
  return view === "history"
    ? renderHistoryChart(report, width, fg)
    : renderShareChart(shareChart(view, report), width, fg);
}

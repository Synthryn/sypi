/**
 * sypi-context — the /tokens deep-dive: `context_report` tool plus the
 * `/tokens` (`/context`) command. Per-item tokens are honest chars/4 sums,
 * never rescaled; the header shows `ctx.getContextUsage()`'s total verbatim.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type ThemeColor,
  bindTheme,
  clampLines,
  genericToolCard,
  readSessionLedgerHistory,
  getSelectListTheme,
  toolCardRenderers,
} from "@synthryn/sypi-coding-agent/extension-api";

import {
  type Component,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  type RenderContext,
  SelectList,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";

import { carvePrompt, type PromptItem } from "./measure.ts";
import {
  computeCost,
  toPromptSlice,
  toToolSlices,
  type TokenCounts,
  type McpAudit,
  type SubagentSpend,
  type TurnSpend,
} from "./composition.ts";
import {
  buildReportWithHistory,
  MAX_ROWS,
  renderAuditLines,
  renderHistoryLines,
  renderMeteredLines,
  renderReportText,
  renderRoutingLines,
  renderSavingsLines,
  renderSpendLines,
  sessionLine,
  type ContextDeps,
  type ContextReport,
} from "./report.ts";
import {
  bar,
  fmtCost,
  fmtDuration,
  type HistoryLedger,
  type MeteredLedger,
  type RoutingLedger,
} from "./routing.ts";
import type { RtkGain, SavingsLedger } from "./savings.ts";

import { fmtTokens } from "./usage.ts";
import { createUsageView, type Fg, type HintRef, renderUsageLines } from "./view.ts";

export { fmtPercent, fmtTokens, mcpServerOf } from "./usage.ts";
export * from "./composition.ts";
export * from "./report.ts";
export * from "./routing.ts";
export * from "./savings.ts";

// ── Convention-A board ───────────────────────────────────────────────────────

export type ContextView =
  | "composition"
  | "spend"
  | "audit"
  | "savings"
  | "metered"
  | "routing"
  | "history";

/** Order the board's `v` key cycles through. */
const VIEW_CYCLE: readonly ContextView[] = [
  "composition",
  "spend",
  "audit",
  "savings",
  "metered",
  "routing",
  "history",
];

/**
 * The argument list `/tokens` advertises, generated from the cycle so a view
 * added there cannot go unadvertised. `composition` is omitted: it is what a
 * bare `/tokens` opens, not something you name.
 */
const VIEW_ARGS = VIEW_CYCLE.filter((view) => view !== "composition").join("|");

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};
export const BOARD_HINT = "↑↓ move · v/tab cycle view · enter/esc close";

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

function stringArgument(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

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

function rowTokens(row: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite?: number;
}): number {
  return row.input + row.output + row.cacheRead + (row.cacheWrite ?? 0);
}

function countNoun(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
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
  if (totalCost > 0) {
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

function shareChart(
  view: Exclude<ContextView, "composition" | "history">,
  report: ContextReport,
): ShareChart {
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

function boardChart(
  view: Exclude<ContextView, "composition">,
  report: ContextReport,
  width: number,
  fg: Fg,
): string[] {
  return view === "history"
    ? renderHistoryChart(report, width, fg)
    : renderShareChart(shareChart(view, report), width, fg);
}

function auditRows(audit: McpAudit): SelectItem[] {
  if (audit.servers.length === 0) return [{ value: "none", label: "(no MCP servers active)" }];
  const denom = Math.max(1, audit.totalTokens);
  return audit.servers.map((s) => ({
    value: `srv:${s.server}`,
    label: s.server,
    description: `${bar(s.tokens, denom)}  ${fmtTokens(s.tokens)} · ${countNoun(s.tools, "tool")}`,
  }));
}

function savingsRows(ledger: SavingsLedger): SelectItem[] {
  if (ledger.sources.length === 0)
    return [{ value: "none", label: "(no savings sources reported)" }];
  const denom = Math.max(1, ...ledger.sources.map((s) => s.tokensSaved));
  return ledger.sources.map((s) => ({
    value: `sav:${s.plugin}`,
    label: s.plugin,
    description: s.measured
      ? `${bar(s.tokensSaved, denom)}  ${fmtTokens(s.tokensSaved)} · ${countNoun(s.events, "event")}`
      : `${"░".repeat(10)}  ${s.note ?? "not measured"}`,
  }));
}

function meteredRows(ledger: MeteredLedger): SelectItem[] {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(all subscription — $0 metered)" }];
  const denom = Math.max(Number.EPSILON, ...ledger.rows.map((row) => row.cost));
  return ledger.rows.map((r) => ({
    value: `met:${r.provider}/${r.model}`,
    label: `${r.provider}/${r.model}`,
    description: `${bar(r.cost, denom)}  ${fmtCost(r.cost)} · ↑${fmtTokens(r.input)} ↓${fmtTokens(r.output)} · ${countNoun(r.turns, "turn")}`,
  }));
}

function routingRows(ledger: RoutingLedger): SelectItem[] {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(no provider-reported usage yet)" }];
  const denom = Math.max(1, ...ledger.rows.map((row) => rowTokens(row)));
  return ledger.rows.map((row) => ({
    value: `route:${row.provider}/${row.model}`,
    label: `${row.provider}/${row.model}`,
    description: `${bar(rowTokens(row), denom)}  ${countNoun(row.requests, "request")} · ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} · cache ${fmtTokens(row.cacheRead)} read / ${fmtTokens(row.cacheWrite)} write`,
  }));
}

function historyRows(ledger: HistoryLedger): SelectItem[] {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(no persisted ledger entries yet)" }];
  const denom = Math.max(1, ...ledger.rows.map((row) => rowTokens(row)));
  return ledger.rows.slice(-MAX_ROWS).map((row) => ({
    value: `history:${row.day}`,
    label: row.day,
    description: `${bar(rowTokens(row), denom)}  ${countNoun(row.requests, "request")} · ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} · cache ${fmtTokens(row.cacheRead)} read / ${fmtTokens(row.cacheWrite)} write · retry ${row.retries.succeeded}/${row.retries.failed}/${row.retries.cancelled}`,
  }));
}

function spendRows(turns: readonly TurnSpend[], subagents: readonly SubagentSpend[]): SelectItem[] {
  const rows: SelectItem[] = [];
  const denom = Math.max(
    1,
    ...turns.map((turn) => rowTokens(turn)),
    ...subagents.map((subagent) => rowTokens(subagent)),
  );
  turns.slice(0, MAX_ROWS).forEach((t) => {
    rows.push({
      value: `turn:${t.turn}`,
      label: `turn ${t.turn}`,
      description: `${bar(rowTokens(t), denom)}  ${fmtCost(t.cost)} · ↑${fmtTokens(t.input)} ↓${fmtTokens(t.output)}${t.model !== "" ? ` · ${t.model}` : ""}`,
    });
  });
  subagents.slice(0, MAX_ROWS).forEach((s, i) => {
    rows.push({
      value: `sub:${i}`,
      label: s.agent === "" ? "subagent" : s.agent,
      description: `${bar(rowTokens(s), denom)}  ${fmtCost(s.cost)} · ↑${fmtTokens(s.input)} ↓${fmtTokens(s.output)} · ${fmtDuration(s.durationMs)}`,
    });
  });
  if (rows.length === 0) rows.push({ value: "none", label: "(no spend recorded)" });
  return rows;
}

function boardHeader(view: ContextView, report: ContextReport): string[] {
  if (view === "spend") {
    return [
      `spend ranking — ${countNoun(report.turns.length, "turn")} · ${countNoun(report.subagents.length, "subagent")}`,
      sessionLine(report),
    ];
  }
  if (view === "audit") {
    return [
      `mcp standing surface — ${fmtTokens(report.audit.totalTokens)} · ${countNoun(report.audit.servers.length, "server")} · ${countNoun(report.audit.totalTools, "tool")}`,
    ];
  }
  if (view === "savings") {
    return [`savings leaderboard — ${fmtTokens(report.savings.totalTokens)} tokens saved`];
  }
  if (view === "routing") {
    return [
      `token routing — ${countNoun(report.routing.rows.length, "provider/model route")} · ${countNoun(report.routing.retries.succeeded, "retry recovery", "retry recoveries")}`,
    ];
  }
  if (view === "history")
    return [`token history — ${countNoun(report.history.rows.length, "recorded day")}`];
  return [`metered spend — ${fmtCost(report.metered.total)} on paid providers`];
}

/** Board rows for a SelectList view (composition mounts its own component). */
function viewRows(view: Exclude<ContextView, "composition">, report: ContextReport): SelectItem[] {
  if (view === "spend") return spendRows(report.turns, report.subagents);
  if (view === "audit") return auditRows(report.audit);
  if (view === "savings") return savingsRows(report.savings);
  if (view === "routing") return routingRows(report.routing);
  if (view === "history") return historyRows(report.history);
  return meteredRows(report.metered);
}

/**
 * The /tokens board (anchored — never a fullscreen overlay). `v` cycles
 * through `VIEW_CYCLE` in place; composition is the interactive
 * map/legend/preview, while each remaining view pairs a compact chart with its
 * pointer-aware detail list.
 */
export function createContextBoard(
  initialView: ContextView,
  report: ContextReport,
  listTheme: SelectListTheme,
  fg: Fg,
  done: () => void,
  hint?: HintRef,
): Component {
  let view: ContextView = initialView;
  const build = (): Component => {
    if (view === "composition") {
      return createUsageView(
        hint !== undefined
          ? { snapshot: report.usage, fg, done, hint }
          : { snapshot: report.usage, fg, done },
      );
    }
    const list = new SelectList(viewRows(view, report), BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
    list.onSelect = (): void => {
      done();
    };
    list.onCancel = (): void => {
      done();
    };
    return list;
  };
  let inner = build();
  return {
    pointerPolicy: "full",
    render(width: number, context?: RenderContext): string[] {
      if (view === "composition") return inner.render(width, context);
      const head = boardHeader(view, report).map((line, index) =>
        fg(index === 0 ? "accent" : "muted", line),
      );
      const chart = boardChart(view, report, width, fg);
      const body = inner.render(width, context?.offset(head.length + chart.length));
      // Framed: the legend goes to the frame footer; standalone: inline it.
      if (hint !== undefined) {
        hint.text = BOARD_HINT;
        return clampLines([...head, ...chart, ...body], width);
      }
      return clampLines([...head, ...chart, ...body, BOARD_HINT], width);
    },
    handleInput(data: string): void {
      if (data === "q") return;
      if (data === "v" || data === "\t") {
        const idx = VIEW_CYCLE.indexOf(view);
        view = VIEW_CYCLE[(idx + 1) % VIEW_CYCLE.length] ?? "composition";
        inner = build();
        return;
      }
      inner.handleInput?.(data);
    },
    invalidate(): void {
      inner.invalidate?.();
    },
  };
}

// ── the one tool ──────────────────────────────────────────────────────────────

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("composition"),
      Type.Literal("spend"),
      Type.Literal("audit"),
      Type.Literal("savings"),
      Type.Literal("metered"),
      Type.Literal("routing"),
      Type.Literal("history"),
    ],
    {
      description:
        "composition = context-window breakdown · spend = per-turn/per-subagent cost · " +
        "audit = per-MCP-server standing token cost · savings = per-plugin savings leaderboard · " +
        "metered = per-provider spend on paid (non-subscription) turns · " +
        "routing = provider/model usage plus retry outcomes · history = bounded daily saved-session trend",
    },
  ),
});

interface ToolDetails {
  op: ContextView;
  report: ContextReport;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  details: ToolDetails | undefined;
  isError?: boolean;
}

function toolError(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function expandedText(details: ToolDetails): string {
  const r = details.report;
  if (details.op === "composition") return renderUsageLines(r.usage).join("\n");
  if (details.op === "spend") {
    return [sessionLine(r), "", ...renderSpendLines(r.turns, r.subagents)].join("\n");
  }
  if (details.op === "audit") return renderAuditLines(r.audit).join("\n");
  if (details.op === "savings") return renderSavingsLines(r.savings).join("\n");
  if (details.op === "routing") return renderRoutingLines(r.routing).join("\n");
  if (details.op === "history") return renderHistoryLines(r.history).join("\n");
  return renderMeteredLines(r.metered).join("\n");
}

/**
 * The compact card spec for `context_report`: the shared package card (no glyph,
 * read-family hue), with the requested `op` as the header target, the report's
 * canonical first line as the one-line summary, and the full report body behind
 * ctrl+o. `execute` stores `expandedText(details)` as the result text, so the
 * generic full-text expansion reproduces the report verbatim — only the outer
 * chrome becomes the shared card.
 */
const contextCard = genericToolCard({
  target: (args) => stringArgument(args, "op") ?? "",
  summarize: (view, theme) => {
    const first = view.text.split("\n")[0]?.trim() ?? "";
    if (view.isError) return theme.fg("error", first || "error");
    return theme.fg("toolOutput", first || "done");
  },
});

// ── host wiring (injected via getDeps for testability) ───────────────────────

export type GetDeps = (api: ExtensionAPI, ctx: ExtensionContext) => ContextDeps;

function realDeps(api: ExtensionAPI, ctx: ExtensionContext): ContextDeps {
  const isOAuth = (provider: string, modelId: string): boolean => {
    const model = ctx.modelRegistry.find(provider, modelId);
    return model !== undefined && ctx.modelRegistry.isUsingOAuth(model);
  };
  const costOf = (modelId: string, tokens: TokenCounts): number | undefined => {
    const slash = modelId.indexOf("/");
    const model =
      slash > 0
        ? ctx.modelRegistry.find(modelId.slice(0, slash), modelId.slice(slash + 1))
        : ctx.modelRegistry.getAll().find((m) => m.id === modelId);
    if (model === undefined) return undefined;
    if (ctx.modelRegistry.isUsingOAuth(model)) return 0; // subscription turn
    return computeCost(model.cost, tokens);
  };
  const optionsFn = (ctx as Partial<ExtensionCommandContext>).getSystemPromptOptions;
  // Feature-detect additive 0.1 host support so older compatible hosts keep the entry fallback.
  const snapshotFn = (ctx as Partial<ExtensionContext>).getContextRuntimeSnapshot;
  const snapshot = typeof snapshotFn === "function" ? snapshotFn.call(ctx) : undefined;
  const snapshotItems = (): readonly PromptItem[] | undefined => {
    if (snapshot === undefined) return undefined;
    return carvePrompt(
      snapshot.systemPrompt,
      toPromptSlice(snapshot.systemPromptOptions),
      toToolSlices(
        api.getAllTools(),
        api.getActiveTools(),
        snapshot.systemPromptOptions.toolSnippets,
      ),
    );
  };
  return {
    cwd: ctx.cwd,
    getContextUsage: () => ctx.getContextUsage(),
    getSystemPrompt: () => snapshot?.systemPrompt ?? ctx.getSystemPrompt(),
    getSystemPromptOptions:
      typeof optionsFn === "function"
        ? optionsFn.bind(ctx)
        : snapshot === undefined
          ? undefined
          : () => snapshot.systemPromptOptions,
    getAllTools: () => api.getAllTools(),
    getActiveTools: () => api.getActiveTools(),
    getEntries: () => ctx.sessionManager.getEntries(),
    getFrozenItems: snapshotItems,
    getContextMessages: () => snapshot?.messages,
    isOAuth,
    costOf,
    readRtkGain: () => readRtkGain(api),
    getHistoryEntries: () => {
      const manager = ctx.sessionManager as Partial<{
        getSessionDir: () => string;
        getSessionFile: () => string | undefined;
      }>;
      if (typeof manager.getSessionDir !== "function") return Promise.resolve([]);
      const excludeSessionFile = manager.getSessionFile?.();
      return readSessionLedgerHistory(
        manager.getSessionDir(),
        excludeSessionFile === undefined ? {} : { excludeSessionFile },
      );
    },
  };
}

const RTK_GAIN_TTL_MS = 60_000;
const RTK_GAIN_TIMEOUT_MS = 4000;

/**
 * The tally, keyed by the host API object so it dies with the session instead
 * of outliving it in module scope. Cached ~60s including the unmeasured
 * outcomes: the CLI blocks up to 4s, and a profile that refuses the exec must
 * not be asked again on every report build.
 */
const rtkGainCache = new WeakMap<ExtensionAPI, { value: RtkGain; timestamp: number }>();

/** rtk ran (or could have) but produced no tally to report. */
const RTK_UNAVAILABLE: RtkGain = { measured: false, reason: "unavailable" };

/** `rtk gain -f json` output → the lifetime tally, or unavailable if it is not in there. */
function parseRtkGain(stdout: string): RtkGain {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return RTK_UNAVAILABLE;
  }
  if (typeof parsed !== "object" || parsed === null) return RTK_UNAVAILABLE;
  const summary = (parsed as Record<string, unknown>)["summary"];
  if (typeof summary !== "object" || summary === null) return RTK_UNAVAILABLE;
  const s = summary as Record<string, unknown>;
  const saved = s["total_saved"];
  if (typeof saved !== "number") return RTK_UNAVAILABLE;
  const commands = s["total_commands"];
  return {
    measured: true,
    tokensSaved: saved,
    events: typeof commands === "number" ? commands : 0,
  };
}

/**
 * rtk's own lifetime savings tally via `rtk gain -f json` (invoked as a CLI,
 * never imported). It goes through `api.exec` — the host's guarded seam — so a
 * profile that denies command execution denies this too; spawning it directly
 * would run a binary the user never got the chance to refuse. A refusal, a
 * failed run, or output without the tally all degrade to an unmeasured row,
 * never to a zero-savings figure.
 */
async function readRtkGain(api: ExtensionAPI): Promise<RtkGain> {
  const now = Date.now();
  const cached = rtkGainCache.get(api);
  if (cached !== undefined && now - cached.timestamp < RTK_GAIN_TTL_MS) return cached.value;
  let value: RtkGain;
  try {
    const result = await api.exec("rtk", ["gain", "-f", "json"], { timeout: RTK_GAIN_TIMEOUT_MS });
    // An exit code means rtk itself ran and failed. A seam that withholds the
    // command rejects instead, and that rejection is the only signal an
    // extension can tell apart from the tool's own failure.
    value = result.code === 0 ? parseRtkGain(result.stdout) : RTK_UNAVAILABLE;
  } catch {
    value = { measured: false, reason: "refused" };
  }
  rtkGainCache.set(api, { value, timestamp: now });
  return value;
}

function parseView(arg: string): ContextView {
  const a = arg.trim().toLowerCase();
  if (a === "spend" || a === "cost" || a === "b") return "spend";
  if (a === "audit" || a === "mcp") return "audit";
  if (a === "savings" || a === "saved" || a === "gain") return "savings";
  if (a === "metered" || a === "paid" || a === "$") return "metered";
  if (a === "routing" || a === "routes" || a === "provider") return "routing";
  if (a === "history" || a === "trend" || a === "over-time") return "history";
  return "composition";
}

/**
 * Wire the `context_report` tool and `/tokens` command (with `/context` alias)
 * against the session-owned immutable runtime snapshot.
 */
export function register(api: ExtensionAPI, getDeps: GetDeps): void {
  api.registerTool<typeof parameters, ToolDetails | undefined>({
    ...toolCardRenderers("context_report", contextCard),
    name: "context_report",
    label: "Tokens",
    description:
      "Inspect the session's context window, spend, and token savings. " +
      "op:composition returns the exact per-item context breakdown (system prompt, tools split " +
      "system/custom/MCP, memory files, skills, user/agent/thinking/tool-call messages, per-tool " +
      "output, free space) — honest chars/4 sums with the host total verbatim. op:spend returns " +
      "per-turn and per-subagent token+dollar cost, ranked. op:audit returns the per-MCP-server " +
      "standing token cost of the tool surface. op:savings returns the per-plugin savings " +
      "leaderboard (rtk + compaction + toolresult + …). op:metered returns per-provider spend on " +
      "paid (non-subscription) turns. op:routing returns live-session provider/model usage components " +
      "only; retries remain unavailable because session entries do not persist retry events.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ToolResult> {
      // Fail closed: SyPi validates against `parameters`, but never trust raw input.
      if (!Check(parameters, params)) {
        return toolError(
          "context_report: op must be composition|spend|audit|savings|metered|routing|history",
        );
      }
      const report = await buildReportWithHistory(getDeps(api, ctx));
      const details: ToolDetails = { op: params.op, report };
      const text = expandedText(details);
      return { content: [{ type: "text", text }], details };
    },
  });

  // /tokens is the human command; /context is an alias for the same handler.
  const handler = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    const view = parseView(args);
    const report = await buildReportWithHistory(getDeps(api, ctx));

    if (ctx.mode !== "tui" || !ctx.hasUI) {
      ctx.ui.notify(renderReportText(report), "info");
      return;
    }

    // Centered floating card: the wide frame lets the composition view
    // lay its map + dotted-leader legend out side-by-side. The frame draws the
    // title on its top rule and the per-view legend on its bottom rule, fed the
    // live hint via the shared ref the board updates on each render.
    const hint: HintRef = { text: BOARD_HINT };
    if (typeof ctx.ui.runBoard !== "function") {
      ctx.ui.notify(renderReportText(report), "info");
      return;
    }
    await ctx.ui.runBoard({
      factory: (_tui, _theme, _keybindings, done) =>
        createContextBoard(
          view,
          report,
          getSelectListTheme(),
          bindTheme(ctx.ui.theme).fg,
          () => done(),
          hint,
        ),
      frame: {
        title: "tokens",
        // A fixed large modal: roomier than the normal default, and never
        // reflowed as the board cycles views or the legend grows.
        size: "large",
        legend: () => [hint.text],
        cancelValue: () => undefined,
      },
      dialog: async () => ctx.ui.notify(renderReportText(report), "info"),
      headless: () => ctx.ui.notify(renderReportText(report), "info"),
    });
  };

  api.registerCommand("tokens", {
    description: `what's eating context now + what's saving it: /tokens [${VIEW_ARGS}]`,
    handler,
  });
  api.registerCommand("context", {
    description:
      "alias of /tokens — context composition, spend, MCP audit, savings, metered, routing, history",
    hidden: true,
    handler,
  });
}

export default function (api: ExtensionAPI): void {
  register(api, realDeps);
}

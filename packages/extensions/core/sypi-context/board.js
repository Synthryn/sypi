import { clampLines, legendLine, Picker } from "@synthryn/sypi-coding-agent/extension-api";
import { boardChart, rowTokens } from "./charts.js";
import { MAX_ROWS, sessionLine } from "./report.js";
import { bar, fmtCost, fmtDuration } from "./routing.js";
import { fmtTokens } from "./usage.js";
import { createUsageView } from "./view.js";
const VIEW_CYCLE = ["composition", "spend", "audit", "savings", "metered", "routing", "history"];
export const VIEW_ARGS = VIEW_CYCLE.filter((view) => view !== "composition").join("|");
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
  regionIdPrefix: "select-item",
};
const BOARD_BINDINGS = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      ["\x1b[A", -1],
      ["\x1b[B", 1],
    ],
    keyHint: "↑↓",
    pointers: ["wheel", "hover"],
    pointerHint: "wheel",
    action: "move",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [
      ["v", 0],
      ["\t", 0],
    ],
    keyHint: "v/tab",
    pointers: [],
    pointerHint: "",
    action: "cycle view",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action: "close",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [["\x1b", 0]],
    keyHint: "esc",
    pointers: [],
    pointerHint: "",
    action: "close",
  },
];
export const BOARD_HINT = legendLine(BOARD_BINDINGS, Number.MAX_SAFE_INTEGER);
function countNoun(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
function auditRows(audit) {
  if (audit.servers.length === 0) return [{ value: "none", label: "(no MCP servers active)" }];
  const denom = Math.max(1, audit.totalTokens);
  return audit.servers.map((s) => ({
    value: `srv:${s.server}`,
    label: s.server,
    description: `${bar(s.tokens, denom)}  ${fmtTokens(s.tokens)} · ${countNoun(s.tools, "tool")}`,
  }));
}
function savingsRows(ledger) {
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
function meteredRows(ledger) {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(all subscription — $0 metered)" }];
  const denom = Math.max(Number.EPSILON, ...ledger.rows.map((row) => row.cost));
  return ledger.rows.map((r) => ({
    value: `met:${r.provider}/${r.model}`,
    label: `${r.provider}/${r.model}`,
    description: `${bar(r.cost, denom)}  ${fmtCost(r.cost)} · ↑${fmtTokens(r.input)} ↓${fmtTokens(r.output)} · ${countNoun(r.turns, "turn")}`,
  }));
}
function routingRows(ledger) {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(no provider-reported usage yet)" }];
  const denom = Math.max(1, ...ledger.rows.map((row) => rowTokens(row)));
  return ledger.rows.map((row) => ({
    value: `route:${row.provider}/${row.model}`,
    label: `${row.provider}/${row.model}`,
    description: `${bar(rowTokens(row), denom)}  ${countNoun(row.requests, "request")} · ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} · cache ${fmtTokens(row.cacheRead)} read / ${fmtTokens(row.cacheWrite)} write`,
  }));
}
function historyRows(ledger) {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(no persisted ledger entries yet)" }];
  const denom = Math.max(1, ...ledger.rows.map((row) => rowTokens(row)));
  return ledger.rows.slice(-MAX_ROWS).map((row) => ({
    value: `history:${row.day}`,
    label: row.day,
    description: `${bar(rowTokens(row), denom)}  ${countNoun(row.requests, "request")} · ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} · cache ${fmtTokens(row.cacheRead)} read / ${fmtTokens(row.cacheWrite)} write · retry ${row.retries.succeeded}/${row.retries.failed}/${row.retries.cancelled}`,
  }));
}
function spendRows(turns, subagents) {
  const rows = [];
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
function boardHeader(view, report) {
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
function viewRows(view, report) {
  if (view === "spend") return spendRows(report.turns, report.subagents);
  if (view === "audit") return auditRows(report.audit);
  if (view === "savings") return savingsRows(report.savings);
  if (view === "routing") return routingRows(report.routing);
  if (view === "history") return historyRows(report.history);
  return meteredRows(report.metered);
}
export function createContextBoard(initialView, report, listTheme, fg, done, hint) {
  let view = initialView;
  const build = () => {
    if (view === "composition") {
      return createUsageView(
        hint !== undefined
          ? { snapshot: report.usage, fg, done, hint }
          : { snapshot: report.usage, fg, done },
      );
    }
    return new Picker({
      items: viewRows(view, report),
      maxVisibleRows: BOARD_MAX_VISIBLE,
      theme: listTheme,
      layout: BOARD_LAYOUT,
      legend: false,
      emptyState: "  no matching commands",
      onSelect: done,
      onCancel: done,
    });
  };
  let inner = build();
  return {
    pointerPolicy: "full",
    render(width, context) {
      if (view === "composition") return inner.render(width, context);
      const head = boardHeader(view, report).map((line, index) =>
        fg(index === 0 ? "accent" : "muted", line),
      );
      const chart = boardChart(view, report, width, fg);
      const body = inner.render(width, context?.offset(head.length + chart.length));
      const boardHint = legendLine(BOARD_BINDINGS, width);
      if (hint !== undefined) {
        hint.text = boardHint;
        return clampLines([...head, ...chart, ...body], width);
      }
      return clampLines([...head, ...chart, ...body, boardHint], width);
    },
    handleInput(data) {
      if (data === "q") return;
      if (data === "v" || data === "\t") {
        const idx = VIEW_CYCLE.indexOf(view);
        view = VIEW_CYCLE[(idx + 1) % VIEW_CYCLE.length] ?? "composition";
        inner = build();
        return;
      }
      inner.handleInput?.(data);
    },
    invalidate() {
      inner.invalidate?.();
    },
  };
}

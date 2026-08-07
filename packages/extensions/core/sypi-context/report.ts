import {
  sessionCost,
  sessionTotals,
  type SessionTotals,
} from "@synthryn/sypi-coding-agent/extension-api";
import type {
  BuildSystemPromptOptions,
  ContextUsage,
  ToolInfo,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  buildUsageSnapshot,
  mcpServerCosts,
  subagentSpends,
  turnSpends,
  type McpAudit,
  type SubagentSpend,
  type TokenCounts,
  type TurnSpend,
} from "./composition.ts";
import type { PromptItem } from "./measure.ts";
import { buildSavings, type RtkGain, type SavingsLedger } from "./savings.ts";
import {
  bar,
  fmtCost,
  fmtDuration,
  meteredSpend,
  tokenHistory,
  tokenRouting,
  type HistoryLedger,
  type MeteredLedger,
  type RoutingLedger,
} from "./routing.ts";
import { fmtTokens, type UsageSnapshot } from "./usage.ts";
import { renderUsageLines } from "./view.ts";

// ── report assembly ─────────────────────────────────────────────────────────

export interface ContextReport {
  /** Exact per-item composition snapshot (honest sums + host total verbatim). */
  usage: UsageSnapshot;
  turns: TurnSpend[];
  subagents: SubagentSpend[];
  /** Whole-session token totals (core `sessionTotals`); undefined when no turns. */
  sessionTokens: SessionTotals | undefined;
  /** Whole-session API cost (core `sessionCost`, OAuth-zeroed); undefined when no turns. */
  sessionCost: number | undefined;
  /** Per-MCP-server standing token cost (the ~67k always-there surface). */
  audit: McpAudit;
  /** Per-plugin savings leaderboard (rtk + compaction + toolresult + …). */
  savings: SavingsLedger;
  /** Per-provider spend on paid turns (the inverse of the OAuth-zeroing). */
  metered: MeteredLedger;
  /** Provider/model usage routing, without session content or retry guesses. */
  routing: RoutingLedger;
  /** Bounded daily cross-session token/retry trend. */
  history: HistoryLedger;
}

export interface ContextDeps {
  /** Session working directory (footer detection for the degraded carve). */
  cwd: string;
  getContextUsage: () => ContextUsage | undefined;
  getSystemPrompt: () => string;
  /** Present only on command contexts — enables the fresh live carve. */
  getSystemPromptOptions: (() => BuildSystemPromptOptions) | undefined;
  getAllTools: () => readonly ToolInfo[];
  getActiveTools: () => readonly string[];
  getEntries: () => readonly unknown[];
  /** Prompt items frozen at the first context event, or undefined pre-turn. */
  getFrozenItems: () => readonly PromptItem[] | undefined;
  /** Latest provider-bound context-event messages, or undefined pre-turn. */
  getContextMessages: () => readonly unknown[] | undefined;
  isOAuth: (provider: string, modelId: string) => boolean;
  costOf: (modelId: string, tokens: TokenCounts) => number | undefined;
  /** rtk's lifetime savings (`rtk gain -f json`) through the host's exec seam, or why not. */
  readRtkGain: () => Promise<RtkGain>;
  /** Content-free ledger entries from recently saved sibling sessions. */
  getHistoryEntries?: () => Promise<readonly unknown[]>;
}

export async function buildReport(deps: ContextDeps): Promise<ContextReport> {
  const tools = deps.getAllTools();
  const entries = deps.getEntries();
  // The rtk tally crosses the host's guarded exec seam, so the whole build
  // waits on it rather than the report carrying a figure that arrives later.
  const rtk = await deps.readRtkGain();
  return {
    usage: buildUsageSnapshot(deps),
    turns: turnSpends(entries, deps.isOAuth),
    subagents: subagentSpends(entries, deps.costOf),
    sessionTokens: sessionTotals(entries),
    sessionCost: sessionCost(entries, deps.isOAuth),
    audit: mcpServerCosts(tools),
    savings: buildSavings({ entries, rtk }),
    metered: meteredSpend(entries, deps.isOAuth),
    routing: tokenRouting(entries),
    history: tokenHistory(entries),
  };
}

/** Add bounded sibling-session ledger records to the live-session report. */
export async function buildReportWithHistory(deps: ContextDeps): Promise<ContextReport> {
  const report = await buildReport(deps);
  if (deps.getHistoryEntries === undefined) return report;
  const historyEntries = await deps.getHistoryEntries();
  return { ...report, history: tokenHistory([...historyEntries, ...deps.getEntries()]) };
}

export function sessionLine(report: ContextReport): string {
  const t = report.sessionTokens;
  const tok =
    t !== undefined
      ? `↑${fmtTokens(t.input)} ↓${fmtTokens(t.output)} cache ${fmtTokens(t.cacheRead)}`
      : "no usage";
  const cost = report.sessionCost;
  const money = cost === undefined ? "" : cost === 0 ? "  (subscription)" : `  ${fmtCost(cost)}`;
  return `session total  ${tok}${money}`;
}

// ── text rendering (plain lines; themed by callers / no-UI fallback) ─────────

export const MAX_ROWS = 20;

export function renderSpendLines(
  turns: readonly TurnSpend[],
  subagents: readonly SubagentSpend[],
): string[] {
  const lines: string[] = ["per-turn spend (by cost)"];
  if (turns.length === 0) {
    lines.push("  (no turns yet)");
  } else {
    for (const t of turns.slice(0, MAX_ROWS)) {
      lines.push(
        `  turn ${String(t.turn).padStart(3)}  ${fmtCost(t.cost).padStart(9)}  ↑${fmtTokens(t.input)} ↓${fmtTokens(t.output)} cache ${fmtTokens(t.cacheRead)}${t.model !== "" ? `  ${t.model}` : ""}`,
      );
    }
  }
  lines.push("");
  lines.push("per-subagent spend (by cost)");
  if (subagents.length === 0) {
    lines.push("  (no subagents this session)");
  } else {
    for (const s of subagents.slice(0, MAX_ROWS)) {
      lines.push(
        `  ${s.agent.padEnd(16)} ${fmtCost(s.cost).padStart(9)}  ↑${fmtTokens(s.input)} ↓${fmtTokens(s.output)}  ${fmtDuration(s.durationMs)}${s.model !== "" ? `  ${s.model}` : ""}`,
      );
    }
  }
  return lines;
}

export function renderAuditLines(audit: McpAudit): string[] {
  const lines: string[] = [
    `mcp standing surface  ${fmtTokens(audit.totalTokens)} across ${audit.servers.length} server(s), ${audit.totalTools} tool(s)`,
  ];
  if (audit.servers.length === 0) {
    lines.push("  (no MCP servers active)");
    return lines;
  }
  const denom = Math.max(1, audit.totalTokens);
  for (const s of audit.servers.slice(0, MAX_ROWS)) {
    lines.push(
      `  ${s.server.padEnd(20)} ${fmtTokens(s.tokens).padStart(7)}  ${bar(s.tokens, denom)}  ${String(s.tools).padStart(3)} tool(s)`,
    );
  }
  return lines;
}

export function renderSavingsLines(ledger: SavingsLedger): string[] {
  const lines: string[] = [
    `savings leaderboard  ${fmtTokens(ledger.totalTokens)} tokens saved (all sources)`,
  ];
  const denom = Math.max(1, ...ledger.sources.map((s) => s.tokensSaved));
  for (const s of ledger.sources) {
    const saved = s.measured ? fmtTokens(s.tokensSaved).padStart(7) : "      —";
    const meter = s.measured ? bar(s.tokensSaved, denom) : "░".repeat(10);
    lines.push(
      `  ${s.plugin.padEnd(12)} ${saved}  ${meter}  ${String(s.events).padStart(4)} ev  ${s.note ?? ""}`,
    );
  }
  return lines;
}

export function renderMeteredLines(ledger: MeteredLedger): string[] {
  const lines: string[] = [`metered spend (paid providers)  ${fmtCost(ledger.total)}`];
  if (ledger.rows.length === 0) {
    lines.push("  (no paid turns — all subscription)");
    return lines;
  }
  for (const r of ledger.rows.slice(0, MAX_ROWS)) {
    lines.push(
      `  ${`${r.provider}/${r.model}`.padEnd(24)} ${fmtCost(r.cost).padStart(9)}  ↑${fmtTokens(r.input)} ↓${fmtTokens(r.output)}  ${r.turns} turn(s)`,
    );
  }
  return lines;
}

export function renderRoutingLines(ledger: RoutingLedger): string[] {
  const lines: string[] = ["token routing (provider/model, live session)"];
  if (ledger.rows.length === 0) {
    lines.push("  (no provider-reported usage yet)");
  } else {
    for (const row of ledger.rows.slice(0, MAX_ROWS)) {
      lines.push(
        `  ${`${row.provider}/${row.model}`.padEnd(24)} ${String(row.requests).padStart(3)} request(s)  ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} cache read ${fmtTokens(row.cacheRead)} write ${fmtTokens(row.cacheWrite)}`,
      );
    }
  }
  lines.push(
    `  retries: ${ledger.retries.scheduled} scheduled · ${ledger.retries.succeeded} succeeded · ${ledger.retries.failed} failed · ${ledger.retries.cancelled} cancelled`,
  );
  return lines;
}

export function renderHistoryLines(ledger: HistoryLedger): string[] {
  const lines: string[] = ["token history (recent saved sessions, daily)"];
  if (ledger.rows.length === 0) {
    lines.push("  (no persisted ledger entries yet)");
    return lines;
  }
  for (const row of ledger.rows.slice(-MAX_ROWS)) {
    lines.push(
      `  ${row.day}  ${String(row.requests).padStart(3)} request(s)  ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} cache read ${fmtTokens(row.cacheRead)} write ${fmtTokens(row.cacheWrite)}  retry ${row.retries.succeeded}/${row.retries.failed}/${row.retries.cancelled}`,
    );
  }
  return lines;
}

/** Full text report (every view) — the no-UI fallback + tool result text. */
export function renderReportText(report: ContextReport): string {
  return [
    ...renderUsageLines(report.usage),
    "",
    sessionLine(report),
    "",
    ...renderSpendLines(report.turns, report.subagents),
    "",
    ...renderAuditLines(report.audit),
    "",
    ...renderSavingsLines(report.savings),
    "",
    ...renderMeteredLines(report.metered),
    "",
    ...renderRoutingLines(report.routing),
    "",
    ...renderHistoryLines(report.history),
  ].join("\n");
}

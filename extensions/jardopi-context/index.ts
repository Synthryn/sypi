/**
 * jardopi-context — the /context deep-dive (PLAN ext, T-107).
 *
 * Domain: context. L1 — imports only `../../core/index.ts` + node builtins +
 * typebox + host `@earendil-works/*` peers; never a peer extension. L2 — exactly
 * one `pi.registerTool` (`context_report`, behaviours via an `op:` param) plus a
 * `/context` command. L3 — reads session entries + Pi platform calls only and
 * writes NO on-disk state: this is a pure read/report surface (no `stateDir`,
 * no `appendEntry`). No L6 (no provider identity).
 *
 * Two views:
 *   (a) composition — how the context window is spent right now: system prompt /
 *       instruction+context files / skills / tool defs / message history, plus
 *       the autocompact buffer and free space. Per-category tokens are a chars/4
 *       estimate reconciled to the real total from `ctx.getContextUsage()` (the
 *       supi rescale model); labelled an approximation when no usage data yet.
 *   (b) spend ranking — per-turn (folded at user-message boundaries) and
 *       per-subagent token+dollar cost, sorted by cost. Per-turn reuses core
 *       `assistantUsageMessage`/`sessionCost` OAuth-zeroing; per-subagent reads
 *       the already-emitted `jardopi.subagents.complete` entries.
 *
 * Every host seam is injected via `getDeps()` so tests never touch a live
 * session (futureExtensionTemplate item 7).
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import type {
  BuildSystemPromptOptions,
  ContextUsage,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import {
  assistantUsageMessage,
  clampLines,
  sessionCost,
  sessionTotals,
  type SessionTotals,
} from "../../core/index.ts";

// ── cross-extension coupling (L1: re-declared, never imported) ───────────────

/**
 * Session-entry customType owned by jardopi-subagents (`usage.ts`
 * COMPLETION_ENTRY). L1 forbids importing another extension, so the literal +
 * the fields we read are re-declared here and narrowed structurally. Keep this
 * byte-identical with jardopi-subagents/usage.ts (grep both on any change).
 */
const SUBAGENT_COMPLETION_ENTRY = "jardopi.subagents.complete";

/** Chars-per-token estimate factor (the supi chars/4 heuristic). */
const CHARS_PER_TOKEN = 4;

/**
 * Fraction of the context window Pi keeps free as the autocompact headroom.
 * Mirrors jardopi-compaction's COMPACT_THRESHOLD (0.8 → 0.2 reserved);
 * re-declared local rather than imported (L1). Display-only.
 */
const AUTOCOMPACT_RESERVE = 0.2;

// ── view (a): composition ────────────────────────────────────────────────────

export type SegmentKey = "system" | "files" | "skills" | "tools" | "history" | "buffer" | "free";

export interface ContextSegment {
  key: SegmentKey;
  label: string;
  tokens: number;
}

export interface CompositionInput {
  /** Real context tokens in use (`getContextUsage().tokens`); null when unknown. */
  tokens: number | null;
  contextWindow: number;
  systemPromptChars: number;
  filesChars: number;
  skillsChars: number;
  toolDefsChars: number;
  historyChars: number;
}

export interface Composition {
  segments: ContextSegment[];
  /** Tokens in use (real total, or the summed chars/4 estimate when approximate). */
  used: number;
  contextWindow: number;
  /** True when there was no real usage total — category tokens are raw estimates. */
  approximate: boolean;
}

const MEASURED_LABELS: Record<Exclude<SegmentKey, "buffer" | "free">, string> = {
  system: "system prompt",
  files: "instruction + context files",
  skills: "skills",
  tools: "tool definitions",
  history: "message history",
};

/**
 * Scale `values` so they sum exactly to `target`, absorbing the rounding
 * remainder into the largest entry (so segments always sum to the real total).
 * An all-zero input stays zero; an exact match is returned untouched.
 */
function reconcile(values: readonly number[], target: number): number[] {
  const sum = values.reduce((acc, v) => acc + v, 0);
  if (sum === 0) return values.map(() => 0);
  if (sum === target) return [...values];
  const scale = target / sum;
  const scaled = values.map((v) => Math.round(v * scale));
  const diff = target - scaled.reduce((acc, v) => acc + v, 0);
  if (diff !== 0 && scaled.length > 0) {
    let maxIdx = 0;
    for (let i = 1; i < scaled.length; i += 1) {
      if ((scaled[i] ?? 0) > (scaled[maxIdx] ?? 0)) maxIdx = i;
    }
    scaled[maxIdx] = Math.max(0, (scaled[maxIdx] ?? 0) + diff);
  }
  return scaled;
}

/**
 * Context-window composition. Estimates each measured category as chars/4, then
 * (when a real total is known) rescales those five so they sum to it exactly;
 * appends the autocompact buffer + free space as their own segments. Without a
 * real total (`tokens: null`) the estimates stand as-is and `approximate` is set.
 */
export function analyzeContext(input: CompositionInput): Composition {
  const keys = ["system", "files", "skills", "tools", "history"] as const;
  const chars: Record<(typeof keys)[number], number> = {
    system: Math.max(0, input.systemPromptChars),
    files: Math.max(0, input.filesChars),
    skills: Math.max(0, input.skillsChars),
    tools: Math.max(0, input.toolDefsChars),
    history: Math.max(0, input.historyChars),
  };
  const estimates = keys.map((k) => Math.round(chars[k] / CHARS_PER_TOKEN));
  const estTotal = estimates.reduce((acc, v) => acc + v, 0);
  const approximate = input.tokens === null;
  const used = approximate ? estTotal : Math.max(0, input.tokens ?? 0);
  const scaled = approximate ? estimates : reconcile(estimates, used);

  const segments: ContextSegment[] = keys.map((k, i) => ({
    key: k,
    label: MEASURED_LABELS[k],
    tokens: scaled[i] ?? 0,
  }));

  const window = Math.max(used, input.contextWindow);
  const buffer = Math.min(Math.max(0, window - used), Math.round(window * AUTOCOMPACT_RESERVE));
  const free = Math.max(0, window - used - buffer);
  segments.push({ key: "buffer", label: "autocompact buffer", tokens: buffer });
  segments.push({ key: "free", label: "free space", tokens: free });

  return { segments, used, contextWindow: window, approximate };
}

// ── view (b): spend ranking ──────────────────────────────────────────────────

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface TurnSpend {
  turn: number;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cost: number;
}

export interface SubagentSpend {
  agent: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  durationMs: number;
  /** Undefined when the model's billing rate could not be resolved. */
  cost: number | undefined;
}

/** Per-million ModelCostRates, mirroring pi-ai's `ModelCost` shape. */
export interface CostRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Dollar cost from per-million rates (pi-ai `calculateCost` math, tier-free). */
export function computeCost(rates: CostRates, tokens: TokenCounts): number {
  return (
    (rates.input * tokens.input +
      rates.output * tokens.output +
      rates.cacheRead * tokens.cacheRead +
      rates.cacheWrite * tokens.cacheWrite) /
    1_000_000
  );
}

function isUserMessage(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "message") return false;
  const message = record["message"];
  if (typeof message !== "object" || message === null) return false;
  return (message as Record<string, unknown>)["role"] === "user";
}

function tokensTotal(row: { input: number; output: number; cacheRead: number }): number {
  return row.input + row.output + row.cacheRead;
}

/**
 * Per-turn spend, folding assistant-usage entries and resetting at every
 * user-message boundary. OAuth (subscription) turns bill $0 via the injected
 * predicate; every other turn sums `usage.cost.total`. Turns with no assistant
 * tokens are dropped. Sorted descending by cost, tie-broken by total tokens.
 */
export function turnSpends(
  entries: readonly unknown[],
  isOAuth: (provider: string, modelId: string) => boolean,
): TurnSpend[] {
  const turns: TurnSpend[] = [];
  let current: TurnSpend | undefined;
  let counter = 0;
  for (const entry of entries) {
    if (isUserMessage(entry)) {
      counter += 1;
      current = { turn: counter, model: "", input: 0, output: 0, cacheRead: 0, cost: 0 };
      turns.push(current);
      continue;
    }
    const msg = assistantUsageMessage(entry);
    if (msg === undefined || current === undefined) continue;
    const u = msg.usage;
    if (typeof u["input"] === "number") current.input += u["input"];
    if (typeof u["output"] === "number") current.output += u["output"];
    if (typeof u["cacheRead"] === "number") current.cacheRead += u["cacheRead"];
    const provider = msg.record["provider"];
    const model = msg.record["model"];
    if (typeof model === "string" && model !== "") current.model = model;
    const oauth =
      typeof provider === "string" && typeof model === "string" && isOAuth(provider, model);
    if (!oauth) {
      const cost = u["cost"];
      if (typeof cost === "object" && cost !== null) {
        const total = (cost as Record<string, unknown>)["total"];
        if (typeof total === "number") current.cost += total;
      }
    }
  }
  return turns
    .filter((t) => tokensTotal(t) > 0)
    .toSorted((a, b) => b.cost - a.cost || tokensTotal(b) - tokensTotal(a));
}

type SubagentRun = Omit<SubagentSpend, "cost">;

/** Structural narrow of a `jardopi.subagents.complete` custom entry. */
function readSubagentRun(entry: unknown): SubagentRun | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "custom" || record["customType"] !== SUBAGENT_COMPLETION_ENTRY) {
    return undefined;
  }
  const data = record["data"];
  if (typeof data !== "object" || data === null) return undefined;
  const d = data as Record<string, unknown>;
  const num = (key: string): number => (typeof d[key] === "number" ? (d[key] as number) : 0);
  const str = (key: string): string => (typeof d[key] === "string" ? (d[key] as string) : "");
  return {
    agent: str("agent"),
    model: str("model"),
    input: num("input"),
    output: num("output"),
    cacheRead: num("cacheRead"),
    cacheWrite: num("cacheWrite"),
    durationMs: num("durationMs"),
  };
}

/**
 * Per-subagent spend from the unread `jardopi.subagents.complete` entries. Cost
 * is derived from the injected `costOf` (model billing rates); undefined when
 * the model can't be resolved. Sorted descending by cost, then total tokens.
 */
export function subagentSpends(
  entries: readonly unknown[],
  costOf: (modelId: string, tokens: TokenCounts) => number | undefined,
): SubagentSpend[] {
  const runs: SubagentSpend[] = [];
  for (const entry of entries) {
    const run = readSubagentRun(entry);
    if (run === undefined) continue;
    const cost = costOf(run.model, {
      input: run.input,
      output: run.output,
      cacheRead: run.cacheRead,
      cacheWrite: run.cacheWrite,
    });
    runs.push({ ...run, cost });
  }
  return runs.toSorted(
    (a, b) => (b.cost ?? -1) - (a.cost ?? -1) || tokensTotal(b) - tokensTotal(a),
  );
}

// ── formatting helpers (local; L1) ──────────────────────────────────────────

/** Compact token count: 1200 → "1.2k", 340000 → "340k", 2500000 → "2.5M". */
export function fmtTokens(count: number): string {
  if (count < 1000) return String(Math.round(count));
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** Dollar cost, or an em-dash when the rate is unknown. */
export function fmtCost(cost: number | undefined): string {
  if (cost === undefined) return "—";
  if (cost === 0) return "$0.00";
  return `$${cost.toFixed(cost < 1 ? 4 : 2)}`;
}

/** Human duration: "820ms" / "4.2s" / "2m05s". */
export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m${String(Math.floor(s % 60)).padStart(2, "0")}s`;
}

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/** A `cells`-wide block bar (Block Elements range — passes the glyph gate). */
function bar(part: number, whole: number, cells = 10): string {
  const filled = whole > 0 ? Math.max(0, Math.min(cells, Math.round((part / whole) * cells))) : 0;
  return "▓".repeat(filled) + "░".repeat(cells - filled);
}

// ── report assembly ─────────────────────────────────────────────────────────

export interface ContextReport {
  composition: Composition;
  turns: TurnSpend[];
  subagents: SubagentSpend[];
  /** Whole-session token totals (core `sessionTotals`); undefined when no turns. */
  sessionTokens: SessionTotals | undefined;
  /** Whole-session API cost (core `sessionCost`, OAuth-zeroed); undefined when no turns. */
  sessionCost: number | undefined;
}

export interface ContextDeps {
  getContextUsage: () => ContextUsage | undefined;
  getSystemPrompt: () => string;
  /** Present only on command contexts — gives the files/skills split. */
  getSystemPromptOptions: (() => BuildSystemPromptOptions) | undefined;
  getAllTools: () => readonly ToolInfo[];
  getEntries: () => readonly unknown[];
  isOAuth: (provider: string, modelId: string) => boolean;
  costOf: (modelId: string, tokens: TokenCounts) => number | undefined;
}

function toolDefChars(tool: ToolInfo): number {
  let chars = tool.name.length + tool.description.length;
  try {
    chars += JSON.stringify(tool.parameters ?? {}).length;
  } catch {
    // circular / non-serialisable params — name+description is enough of an estimate
  }
  return chars;
}

/** Rough char count of the message-history content across session entries. */
function historyChars(entries: readonly unknown[]): number {
  let chars = 0;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "message") continue;
    const message = record["message"];
    if (typeof message !== "object" || message === null) continue;
    const content = (message as Record<string, unknown>)["content"];
    if (typeof content === "string") {
      chars += content.length;
    } else if (content !== undefined) {
      try {
        chars += JSON.stringify(content).length;
      } catch {
        // ignore non-serialisable content
      }
    }
  }
  return chars;
}

/** Compose the full context report from injected deps. */
export function buildReport(deps: ContextDeps): ContextReport {
  const usage = deps.getContextUsage();
  const opts = deps.getSystemPromptOptions?.();
  const filesChars = (opts?.contextFiles ?? []).reduce((acc, f) => acc + f.content.length, 0);
  const skillsChars = (opts?.skills ?? []).reduce(
    (acc, s) => acc + s.name.length + s.description.length,
    0,
  );
  const fullPrompt = deps.getSystemPrompt();
  const systemPromptChars = Math.max(0, fullPrompt.length - filesChars - skillsChars);
  const toolDefsChars = deps.getAllTools().reduce((acc, t) => acc + toolDefChars(t), 0);
  const entries = deps.getEntries();

  const composition = analyzeContext({
    tokens: usage?.tokens ?? null,
    contextWindow: usage?.contextWindow ?? 0,
    systemPromptChars,
    filesChars,
    skillsChars,
    toolDefsChars,
    historyChars: historyChars(entries),
  });

  return {
    composition,
    turns: turnSpends(entries, deps.isOAuth),
    subagents: subagentSpends(entries, deps.costOf),
    sessionTokens: sessionTotals(entries),
    sessionCost: sessionCost(entries, deps.isOAuth),
  };
}

/** One-line whole-session summary from the promoted core helpers. */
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

/** Cap on rendered spend rows per section. */
const MAX_ROWS = 20;

export function renderCompositionLines(comp: Composition): string[] {
  const lines: string[] = [];
  lines.push(
    comp.contextWindow > 0
      ? `context  ${fmtTokens(comp.used)} / ${fmtTokens(comp.contextWindow)}  (${pct(comp.used, comp.contextWindow)}% used)`
      : `context  ${fmtTokens(comp.used)} used`,
  );
  if (comp.approximate) {
    lines.push("no usage data — send a message to refresh (estimates shown)");
  }
  const denom = comp.contextWindow > 0 ? comp.contextWindow : Math.max(1, comp.used);
  for (const seg of comp.segments) {
    lines.push(
      `  ${seg.label.padEnd(28)} ${fmtTokens(seg.tokens).padStart(7)}  ${bar(seg.tokens, denom)}  ${String(pct(seg.tokens, denom)).padStart(3)}%`,
    );
  }
  return lines;
}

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

/** Full text report (both views) — the no-UI fallback + tool result text. */
export function renderReportText(report: ContextReport): string {
  return [
    ...renderCompositionLines(report.composition),
    "",
    sessionLine(report),
    "",
    ...renderSpendLines(report.turns, report.subagents),
  ].join("\n");
}

// ── Convention-A board ───────────────────────────────────────────────────────

export type ContextView = "composition" | "spend";

/** Board selection result: the row the user drilled into, or undefined (Esc). */
export interface BoardDrill {
  view: ContextView;
  value: string;
}

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};
export const BOARD_HINT = "enter drill-in · v toggle view · esc close";

function compositionRows(comp: Composition): SelectItem[] {
  const denom = comp.contextWindow > 0 ? comp.contextWindow : Math.max(1, comp.used);
  return comp.segments.map((seg) => ({
    value: seg.key,
    label: seg.label,
    description: `${fmtTokens(seg.tokens)}  ${bar(seg.tokens, denom)} ${pct(seg.tokens, denom)}%`,
  }));
}

function spendRows(turns: readonly TurnSpend[], subagents: readonly SubagentSpend[]): SelectItem[] {
  const rows: SelectItem[] = [];
  turns.slice(0, MAX_ROWS).forEach((t) => {
    rows.push({
      value: `turn:${t.turn}`,
      label: `turn ${t.turn}`,
      description: `${fmtCost(t.cost)}  ↑${fmtTokens(t.input)} ↓${fmtTokens(t.output)}${t.model !== "" ? `  ${t.model}` : ""}`,
    });
  });
  subagents.slice(0, MAX_ROWS).forEach((s, i) => {
    rows.push({
      value: `sub:${i}`,
      label: s.agent === "" ? "subagent" : s.agent,
      description: `${fmtCost(s.cost)}  ↑${fmtTokens(s.input)} ↓${fmtTokens(s.output)}  ${fmtDuration(s.durationMs)}`,
    });
  });
  if (rows.length === 0) rows.push({ value: "none", label: "(no spend recorded)" });
  return rows;
}

function boardHeader(view: ContextView, report: ContextReport): string[] {
  if (view === "composition") {
    const c = report.composition;
    const head =
      c.contextWindow > 0
        ? `context composition — ${fmtTokens(c.used)} / ${fmtTokens(c.contextWindow)} (${pct(c.used, c.contextWindow)}%)`
        : `context composition — ${fmtTokens(c.used)} used`;
    return c.approximate ? [head, "(estimates — no usage data yet)"] : [head];
  }
  return [
    `spend ranking — ${report.turns.length} turns · ${report.subagents.length} subagents`,
    sessionLine(report),
  ];
}

/**
 * The /context board: a `SelectList` (Convention A) with an in-place view
 * toggle. Enter drills into the highlighted row, `v` toggles composition/spend,
 * Esc dismisses. Mirrors jardopi-subagents' `createAgentPicker` wrapper.
 */
export function createContextBoard(
  initialView: ContextView,
  report: ContextReport,
  listTheme: SelectListTheme,
  done: (result: BoardDrill | undefined) => void,
): Component {
  let view: ContextView = initialView;
  const build = (): SelectList => {
    const items =
      view === "composition"
        ? compositionRows(report.composition)
        : spendRows(report.turns, report.subagents);
    const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
    list.onSelect = (item): void => {
      done(item.value === "none" ? undefined : { view, value: item.value });
    };
    list.onCancel = (): void => {
      done(undefined);
    };
    return list;
  };
  let list = build();
  return {
    render(width: number): string[] {
      return clampLines([...boardHeader(view, report), ...list.render(width), BOARD_HINT], width);
    },
    handleInput(data: string): void {
      if (data === "v" || data === "\t") {
        view = view === "composition" ? "spend" : "composition";
        list = build();
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/** Detail text for a drilled-in board row. */
export function drillDetail(report: ContextReport, drill: BoardDrill): string {
  if (drill.view === "composition") {
    const seg = report.composition.segments.find((s) => s.key === drill.value);
    if (seg === undefined) return "no such segment";
    const denom =
      report.composition.contextWindow > 0
        ? report.composition.contextWindow
        : Math.max(1, report.composition.used);
    return `${seg.label}: ${fmtTokens(seg.tokens)} tokens (${pct(seg.tokens, denom)}% of window)`;
  }
  if (drill.value.startsWith("turn:")) {
    const turn = Number(drill.value.slice("turn:".length));
    const t = report.turns.find((row) => row.turn === turn);
    if (t === undefined) return "no such turn";
    return `turn ${t.turn}: ${fmtCost(t.cost)} · ↑${fmtTokens(t.input)} ↓${fmtTokens(t.output)} cache ${fmtTokens(t.cacheRead)}${t.model !== "" ? ` · ${t.model}` : ""}`;
  }
  const idx = Number(drill.value.slice("sub:".length));
  const s = report.subagents[idx];
  if (s === undefined) return "no such subagent";
  return `${s.agent === "" ? "subagent" : s.agent}: ${fmtCost(s.cost)} · ↑${fmtTokens(s.input)} ↓${fmtTokens(s.output)} · ${fmtDuration(s.durationMs)}${s.model !== "" ? ` · ${s.model}` : ""}`;
}

// ── the one tool (L2) ────────────────────────────────────────────────────────

const parameters = Type.Object({
  op: Type.Union([Type.Literal("composition"), Type.Literal("spend")], {
    description: "composition = context-window breakdown · spend = per-turn/per-subagent cost",
  }),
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

function isToolDetails(value: unknown): value is ToolDetails {
  return (
    typeof value === "object" &&
    value !== null &&
    ((value as Record<string, unknown>)["op"] === "composition" ||
      (value as Record<string, unknown>)["op"] === "spend")
  );
}

function collapsedSummary(details: ToolDetails): string {
  if (details.op === "composition") {
    const c = details.report.composition;
    return c.contextWindow > 0
      ? `context ${fmtTokens(c.used)}/${fmtTokens(c.contextWindow)} (${pct(c.used, c.contextWindow)}%)`
      : `context ${fmtTokens(c.used)} used${c.approximate ? " (estimate)" : ""}`;
  }
  const top = details.report.turns[0];
  return `spend: ${details.report.turns.length} turns · ${details.report.subagents.length} subagents${top !== undefined ? ` · top ${fmtCost(top.cost)}` : ""}`;
}

function expandedText(details: ToolDetails): string {
  return details.op === "composition"
    ? renderCompositionLines(details.report.composition).join("\n")
    : [
        sessionLine(details.report),
        "",
        ...renderSpendLines(details.report.turns, details.report.subagents),
      ].join("\n");
}

/** Minimal pi-tui Component (structural — no runtime import, L7). */
interface LineComponent {
  render(width: number): string[];
  invalidate(): void;
}

function lineComponent(build: (width: number) => string[]): LineComponent {
  let cache: { width: number; lines: string[] } | undefined;
  return {
    render(width: number): string[] {
      if (cache === undefined || cache.width !== width) {
        cache = { width, lines: clampLines(build(width), width) };
      }
      return cache.lines;
    },
    invalidate(): void {
      cache = undefined;
    },
  };
}

// ── host wiring (injected via getDeps for testability) ───────────────────────

export type GetDeps = (pi: ExtensionAPI, ctx: ExtensionContext) => ContextDeps;

/** Real deps from a live pi + ctx. */
function realDeps(pi: ExtensionAPI, ctx: ExtensionContext): ContextDeps {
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
  return {
    getContextUsage: () => ctx.getContextUsage(),
    getSystemPrompt: () => ctx.getSystemPrompt(),
    getSystemPromptOptions: typeof optionsFn === "function" ? optionsFn.bind(ctx) : undefined,
    getAllTools: () => pi.getAllTools(),
    getEntries: () => ctx.sessionManager.getEntries(),
    isOAuth,
    costOf,
  };
}

function parseView(arg: string): ContextView {
  const a = arg.trim().toLowerCase();
  return a === "spend" || a === "cost" || a === "b" ? "spend" : "composition";
}

/** Wire the `context_report` tool + `/context` command using an injected deps factory. */
export function register(pi: ExtensionAPI, getDeps: GetDeps): void {
  pi.registerTool<typeof parameters, ToolDetails | undefined>({
    name: "context_report",
    label: "Context",
    description:
      "Inspect the session's context window and spend. op:composition returns the " +
      "context-window category breakdown (system prompt, files, skills, tool defs, " +
      "message history, autocompact buffer, free space). op:spend returns per-turn and " +
      "per-subagent token+dollar cost, ranked by cost.",
    parameters,
    execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ToolResult> {
      // Fail closed: Pi validates against `parameters`, but never trust raw input.
      if (!Check(parameters, params)) {
        return Promise.resolve(toolError("context_report: op must be 'composition' or 'spend'"));
      }
      const report = buildReport(getDeps(pi, ctx));
      const details: ToolDetails = { op: params.op, report };
      const text = expandedText(details);
      return Promise.resolve({ content: [{ type: "text", text }], details });
    },
    renderResult(result, options, theme, context) {
      if (context.isError || !isToolDetails(result.details)) {
        const text = result.content
          .map((c) => (c.type === "text" ? c.text : ""))
          .filter((t) => t !== "")
          .join("\n");
        return lineComponent((width) =>
          clampLines([text], width).map((line) =>
            theme.fg(context.isError ? "error" : "toolOutput", line),
          ),
        );
      }
      const details = result.details;
      return lineComponent((_width) => {
        const body = options.expanded ? expandedText(details) : collapsedSummary(details);
        return body.split("\n").map((line) => theme.fg("toolOutput", line));
      });
    },
  });

  pi.registerCommand("context", {
    description: "Context window composition + per-turn/per-subagent spend: /context [spend]",
    handler: async (args, ctx): Promise<void> => {
      const view = parseView(args);
      const report = buildReport(getDeps(pi, ctx));

      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify(renderReportText(report), "info");
        return;
      }

      const drill = await ctx.ui.custom<BoardDrill | undefined>(
        (_tui, _theme, _keybindings, done) =>
          createContextBoard(view, report, getSelectListTheme(), done),
        { overlay: false },
      );
      if (drill === undefined) return;
      ctx.ui.notify(drillDetail(report, drill), "info");
    },
  });
}

export default function (pi: ExtensionAPI): void {
  register(pi, realDeps);
}

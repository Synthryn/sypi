/**
 * sypi-context — the /tokens deep-dive: `context_report` tool plus the
 * `/tokens` (`/context`) command. Per-item tokens are honest chars/4 sums,
 * never rescaled; the header shows `ctx.getContextUsage()`'s total verbatim.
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
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  assistantUsageMessage,
  bindTheme,
  clampLines,
  genericToolCard,
  readSessionLedgerHistory,
  getSelectListTheme,
  sessionCost,
  sessionTotals,
  toolCardRenderers,
  type SessionTotals,
} from "@synthryn/sypi-coding-agent/extension-api";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { execFileSync } from "node:child_process";
import {
  carvePrompt,
  type PromptItem,
  type PromptOptionsSlice,
  type ToolSlice,
} from "./measure.ts";
import { classifyUsage, fmtTokens, mcpServerOf, type UsageSnapshot } from "./usage.ts";
import { createUsageView, type Fg, type HintRef, renderUsageLines } from "./view.ts";

export { fmtPercent, fmtTokens, mcpServerOf } from "./usage.ts";

// ── cross-extension coupling (re-declared, never imported) ───────────────────

/**
 * Session-entry customType owned by sypi-subagents (`usage.ts`
 * COMPLETION_ENTRY), re-declared and narrowed structurally since extensions
 * can't import each other. Keep byte-identical with core/subagents/usage.ts.
 */
const SUBAGENT_COMPLETION_ENTRY = "sypi.subagents.complete";

const CHARS_PER_TOKEN = 4;

function stringArgument(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

// ── view (a): composition — exact per-item accounting ────────────────────────

export function toPromptSlice(options: BuildSystemPromptOptions): PromptOptionsSlice {
  return {
    cwd: options.cwd,
    homeDir: process.env["HOME"],
    customPrompt: options.customPrompt,
    appendSystemPrompt: options.appendSystemPrompt,
    contextFilePaths: options.contextFiles?.map((file) => file.path),
    skills: options.skills
      ?.filter((skill) => !skill.disableModelInvocation)
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        filePath: skill.filePath,
      })),
  };
}

export function toToolSlices(
  allTools: readonly ToolInfo[],
  activeNames: readonly string[],
  toolSnippets: Readonly<Record<string, string>> | undefined,
): ToolSlice[] {
  const active = new Set(activeNames);
  return allTools
    .filter((tool) => active.has(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      parametersJson: toolParametersJson(tool),
      snippet: toolSnippets?.[tool.name],
      guidelines: tool.promptGuidelines ?? [],
      // Optional-chained defensively: harness fakes may omit sourceInfo.
      source: tool.sourceInfo?.source ?? "unknown",
    }));
}

function toolParametersJson(tool: ToolInfo): string {
  try {
    return JSON.stringify(tool.parameters ?? {}) ?? "{}";
  } catch {
    // circular / non-serialisable params — name+description is enough of an estimate
    return "{}";
  }
}

/** Session-entry messages — the fallback before any context event was seen. */
function messagesFromEntries(entries: readonly unknown[]): unknown[] {
  const messages: unknown[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] === "message" && record["message"] !== undefined) {
      messages.push(record["message"]);
    }
  }
  return messages;
}

/**
 * The composition snapshot. A command ctx carves the live prompt fresh;
 * otherwise falls back to the frozen first-turn capture. Per-item sums stay
 * honest; the host total rides along verbatim.
 */
export function buildUsageSnapshot(deps: ContextDeps): UsageSnapshot {
  const options = deps.getSystemPromptOptions?.();
  const items =
    options !== undefined
      ? carvePrompt(
          deps.getSystemPrompt(),
          toPromptSlice(options),
          toToolSlices(deps.getAllTools(), deps.getActiveTools(), options.toolSnippets),
        )
      : (deps.getFrozenItems() ??
        carvePrompt(
          deps.getSystemPrompt(),
          { cwd: deps.cwd },
          toToolSlices(deps.getAllTools(), deps.getActiveTools(), undefined),
        ));
  const messages = deps.getContextMessages() ?? messagesFromEntries(deps.getEntries());
  return classifyUsage({ items, messages, reported: deps.getContextUsage() });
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

/** Per-million cost rates (input/output/cacheRead/cacheWrite). */
export interface CostRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Dollar cost from per-million rates. */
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
 * user-message boundary. OAuth turns bill $0; turns with no assistant tokens
 * are dropped. Sorted descending by cost, tie-broken by total tokens.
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

/** Structural narrow of a `sypi.subagents.complete` custom entry. */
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
 * Per-subagent spend from the unread `sypi.subagents.complete` entries. Cost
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

// ── view (c): MCP standing-surface audit ─────────────────────────────────────
// (`mcpServerOf` — the `<server>__<tool>` naming split — lives in usage.ts.)

export interface ServerCost {
  server: string;
  tools: number;
  tokens: number;
}

export interface McpAudit {
  servers: ServerCost[];
  totalTokens: number;
  totalTools: number;
}

/**
 * Per-MCP-server standing token cost: every tool's schema a server puts on
 * the model's surface, grouped by server and summed as chars/4 — the
 * "always-there" audit. Sorted by tokens desc, name-tie-broken.
 */
export function mcpServerCosts(tools: readonly ToolInfo[]): McpAudit {
  const byServer = new Map<string, { tools: number; chars: number }>();
  for (const tool of tools) {
    const server = mcpServerOf(tool.name);
    if (server === undefined) continue;
    const acc = byServer.get(server) ?? { tools: 0, chars: 0 };
    acc.tools += 1;
    acc.chars += toolDefChars(tool);
    byServer.set(server, acc);
  }
  const servers: ServerCost[] = [...byServer.entries()]
    .map(([server, v]) => ({
      server,
      tools: v.tools,
      tokens: Math.round(v.chars / CHARS_PER_TOKEN),
    }))
    .toSorted((a, b) => b.tokens - a.tokens || a.server.localeCompare(b.server));
  return {
    servers,
    totalTokens: servers.reduce((acc, s) => acc + s.tokens, 0),
    totalTools: servers.reduce((acc, s) => acc + s.tools, 0),
  };
}

// ── view (d): savings leaderboard ────────────────────────────────────────────

export type SavingsScope = "session" | "lifetime";

export interface SavingsSource {
  plugin: string;
  /** Estimated tokens this source has saved (chars/4 for the char-based sources). */
  tokensSaved: number;
  /** Count of savings events (truncations, condensations, proxied commands…). */
  events: number;
  /** True when the number came from a real signal; false when there is none to read. */
  measured: boolean;
  scope: SavingsScope;
  note?: string;
}

export interface SavingsLedger {
  sources: SavingsSource[];
  /** Sum of every source's tokensSaved (mixed scope — see each row's `scope`). */
  totalTokens: number;
}

/** sypi-compaction's tool-result truncation marker core: `[N chars truncated]`. */
const TRUNCATION_MARKER = /\[(\d+) chars truncated\]/g;
/**
 * coding-agent tool-result policy truncation note. Its stats clause states both sides of
 * the trade — `kept <N> of <M> lines, <kept size> of <original size>` — so the
 * saving reads off the note itself.
 */
const TRUNCATION_NOTE =
  /\[sypi: [^\n]*? - kept \d+ of \d+ lines, ([\d.]+) (B|kB|MB) of ([\d.]+) (B|kB|MB) - /g;

/** The units coding-agent policy note formats sizes in, in bytes. */
const BYTE_UNITS: Readonly<Record<string, number>> = { B: 1, kB: 1024, MB: 1024 * 1024 };

/** One `<number> <unit>` size out of a truncation note, in bytes; undefined if unreadable. */
function parseNoteBytes(value: string | undefined, unit: string | undefined): number | undefined {
  const scale = unit === undefined ? undefined : BYTE_UNITS[unit];
  const size = Number(value);
  if (scale === undefined || !Number.isFinite(size)) return undefined;
  return size * scale;
}

/**
 * Every leaf string across the session entries, flattened so the char-based
 * savings scanners can read the markers peer extensions left in the
 * transcript. Depth-bounded so a pathological entry can't spin.
 */
export function collectStrings(entries: readonly unknown[]): string[] {
  const out: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (depth > 8) return;
    if (typeof value === "string") {
      out.push(value);
    } else if (Array.isArray(value)) {
      for (const v of value) walk(v, depth + 1);
    } else if (typeof value === "object" && value !== null) {
      for (const v of Object.values(value as Record<string, unknown>)) walk(v, depth + 1);
    }
  };
  for (const entry of entries) walk(entry, 0);
  return out;
}

/** Chars trimmed by sypi-compaction's tool-result truncation, summed → tokens. */
export function compactionSavings(strings: readonly string[]): {
  tokensSaved: number;
  events: number;
} {
  let chars = 0;
  let events = 0;
  for (const s of strings) {
    for (const m of s.matchAll(TRUNCATION_MARKER)) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) {
        chars += n;
        events += 1;
      }
    }
  }
  return { tokensSaved: Math.round(chars / CHARS_PER_TOKEN), events };
}

/**
 * Chars saved by coding-agent tool-result condensers: per truncation note, the
 * original size minus what survived. kB/MB figures are rounded to one decimal
 * in the note, so a large result's saving is approximate — never fabricated.
 */
export function toolresultSavings(strings: readonly string[]): {
  tokensSaved: number;
  events: number;
} {
  let chars = 0;
  let events = 0;
  for (const s of strings) {
    for (const m of s.matchAll(TRUNCATION_NOTE)) {
      const kept = parseNoteBytes(m[1], m[2]);
      const original = parseNoteBytes(m[3], m[4]);
      if (kept === undefined || original === undefined) continue;
      events += 1;
      chars += Math.max(0, original - kept);
    }
  }
  return { tokensSaved: Math.round(chars / CHARS_PER_TOKEN), events };
}

export interface SavingsInput {
  entries: readonly unknown[];
  /** rtk's own lifetime tally (`rtk gain`), or undefined when rtk/gain is unavailable. */
  rtk: { tokensSaved: number; events: number } | undefined;
}

/**
 * The unified savings receipt: one row per plugin, folded into a single
 * total. rtk/compaction/toolresult are measured; inclean/slop show as honest
 * unmeasured rows rather than a fabricated number.
 */
export function buildSavings(input: SavingsInput): SavingsLedger {
  const strings = collectStrings(input.entries);
  const compaction = compactionSavings(strings);
  const toolresult = toolresultSavings(strings);
  const sources: SavingsSource[] = [
    {
      plugin: "rtk",
      tokensSaved: input.rtk?.tokensSaved ?? 0,
      events: input.rtk?.events ?? 0,
      measured: input.rtk !== undefined,
      scope: "lifetime",
      note: input.rtk === undefined ? "run `rtk gain` — tally unavailable" : "lifetime (rtk gain)",
    },
    {
      plugin: "compaction",
      tokensSaved: compaction.tokensSaved,
      events: compaction.events,
      measured: compaction.events > 0,
      scope: "session",
      note: "tool-result truncation",
    },
    {
      plugin: "toolresult",
      tokensSaved: toolresult.tokensSaved,
      events: toolresult.events,
      measured: toolresult.events > 0,
      scope: "session",
      note: "condenser",
    },
    {
      plugin: "inclean",
      tokensSaved: 0,
      events: 0,
      measured: false,
      scope: "session",
      note: "input filler-strip — not metered",
    },
    {
      plugin: "slop",
      tokensSaved: 0,
      events: 0,
      measured: false,
      scope: "session",
      note: "quality scanner — no token savings",
    },
  ];
  const ranked = sources.toSorted(
    (a, b) => Number(b.measured) - Number(a.measured) || b.tokensSaved - a.tokensSaved,
  );
  return { sources: ranked, totalTokens: sources.reduce((acc, s) => acc + s.tokensSaved, 0) };
}

// ── view (e): metered-spend sub-ledger (the inverse of OAuth-zeroing) ─────────

export interface MeteredRow {
  provider: string;
  model: string;
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cost: number;
}

export interface MeteredLedger {
  rows: MeteredRow[];
  /** Total real dollars spent on paid (non-subscription) turns. */
  total: number;
}

// ── view (f): provider/model routing ────────────────────────────────────────

/**
 * One live-session provider/model route. This is deliberately usage-only: it
 * contains no prompt, file, tool, project, or credential data.
 */
export interface RoutingRow {
  provider: string;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface RoutingLedger {
  rows: RoutingRow[];
  retries: RetryCounts;
}

export interface RetryCounts {
  scheduled: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export interface HistoryRow {
  day: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  retries: RetryCounts;
}

export interface HistoryLedger {
  rows: HistoryRow[];
}

function retryCounts(): RetryCounts {
  return { scheduled: 0, succeeded: 0, failed: 0, cancelled: 0 };
}

function timestampDay(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  return value.slice(0, 10);
}

/** Bounded daily timeline from T-008's content-free session ledger. */
export function tokenHistory(entries: readonly unknown[]): HistoryLedger {
  const byDay = new Map<string, HistoryRow>();
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const day = timestampDay(record["timestamp"]);
    if (day === undefined) continue;
    const row = byDay.get(day) ?? {
      day,
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      retries: retryCounts(),
    };
    if (record["type"] === "token_usage") {
      const input = record["input"];
      const output = record["output"];
      const cacheRead = record["cacheRead"];
      const cacheWrite = record["cacheWrite"];
      if (
        typeof input !== "number" ||
        typeof output !== "number" ||
        typeof cacheRead !== "number" ||
        typeof cacheWrite !== "number"
      )
        continue;
      row.requests += 1;
      row.input += input;
      row.output += output;
      row.cacheRead += cacheRead;
      row.cacheWrite += cacheWrite;
      byDay.set(day, row);
      continue;
    }
    if (record["type"] === "retry") {
      const outcome = record["outcome"];
      if (
        outcome === "scheduled" ||
        outcome === "succeeded" ||
        outcome === "failed" ||
        outcome === "cancelled"
      ) {
        row.retries[outcome] += 1;
        byDay.set(day, row);
      }
    }
  }
  return { rows: [...byDay.values()].toSorted((a, b) => a.day.localeCompare(b.day)) };
}

/**
 * Group provider-reported token components by the route that served them.
 * Unknown routes are excluded rather than attributed by guesswork. Automatic
 * retry events are not persisted, so this report never labels a request one.
 */
export function tokenRouting(entries: readonly unknown[]): RoutingLedger {
  const byRoute = new Map<string, RoutingRow>();
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    const provider = msg.record["provider"];
    const model = msg.record["model"];
    if (
      typeof provider !== "string" ||
      provider === "" ||
      typeof model !== "string" ||
      model === ""
    ) {
      continue;
    }
    const key = `${provider}\u0000${model}`;
    const row = byRoute.get(key) ?? {
      provider,
      model,
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    };
    row.requests += 1;
    const usage = msg.usage;
    if (typeof usage["input"] === "number") row.input += usage["input"];
    if (typeof usage["output"] === "number") row.output += usage["output"];
    if (typeof usage["cacheRead"] === "number") row.cacheRead += usage["cacheRead"];
    if (typeof usage["cacheWrite"] === "number") row.cacheWrite += usage["cacheWrite"];
    byRoute.set(key, row);
  }
  const retries = retryCounts();
  for (const history of tokenHistory(entries).rows) {
    retries.scheduled += history.retries.scheduled;
    retries.succeeded += history.retries.succeeded;
    retries.failed += history.retries.failed;
    retries.cancelled += history.retries.cancelled;
  }
  return {
    rows: [...byRoute.values()].toSorted(
      (a, b) =>
        tokensTotal(b) + b.cacheWrite - (tokensTotal(a) + a.cacheWrite) ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model),
    ),
    retries,
  };
}

/**
 * Per-provider spend on turns that fell to a PAID provider — the inverse of
 * `sessionCost`'s OAuth-zeroing. Grouped by provider+model; subscription
 * turns are dropped. Sorted by cost desc.
 */
export function meteredSpend(
  entries: readonly unknown[],
  isOAuth: (provider: string, modelId: string) => boolean,
): MeteredLedger {
  const byKey = new Map<string, MeteredRow>();
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    const provider = msg.record["provider"];
    const model = msg.record["model"];
    if (typeof provider !== "string" || typeof model !== "string") continue;
    if (isOAuth(provider, model)) continue; // subscription — zeroed, not metered
    const key = `${provider}/${model}`;
    const row = byKey.get(key) ?? {
      provider,
      model,
      turns: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cost: 0,
    };
    const u = msg.usage;
    row.turns += 1;
    if (typeof u["input"] === "number") row.input += u["input"];
    if (typeof u["output"] === "number") row.output += u["output"];
    if (typeof u["cacheRead"] === "number") row.cacheRead += u["cacheRead"];
    const cost = u["cost"];
    if (typeof cost === "object" && cost !== null) {
      const total = (cost as Record<string, unknown>)["total"];
      if (typeof total === "number") row.cost += total;
    }
    byKey.set(key, row);
  }
  const rows = [...byKey.values()].toSorted(
    (a, b) => b.cost - a.cost || a.provider.localeCompare(b.provider),
  );
  return { rows, total: rows.reduce((acc, r) => acc + r.cost, 0) };
}

// ── formatting helpers (local; fmtTokens lives in usage.ts) ─────────────────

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

/** A `cells`-wide block bar (Block Elements range — passes the glyph gate). */
function bar(part: number, whole: number, cells = 10): string {
  const filled = whole > 0 ? Math.max(0, Math.min(cells, Math.round((part / whole) * cells))) : 0;
  return "▓".repeat(filled) + "░".repeat(cells - filled);
}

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
  /** rtk's lifetime savings (`rtk gain -f json`), or undefined when unavailable. */
  readRtkGain: () => { tokensSaved: number; events: number } | undefined;
  /** Content-free ledger entries from recently saved sibling sessions. */
  getHistoryEntries?: () => Promise<readonly unknown[]>;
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

export function buildReport(deps: ContextDeps): ContextReport {
  const tools = deps.getAllTools();
  const entries = deps.getEntries();
  return {
    usage: buildUsageSnapshot(deps),
    turns: turnSpends(entries, deps.isOAuth),
    subagents: subagentSpends(entries, deps.costOf),
    sessionTokens: sessionTotals(entries),
    sessionCost: sessionCost(entries, deps.isOAuth),
    audit: mcpServerCosts(tools),
    savings: buildSavings({ entries, rtk: deps.readRtkGain() }),
    metered: meteredSpend(entries, deps.isOAuth),
    routing: tokenRouting(entries),
    history: tokenHistory(entries),
  };
}

/** Add bounded sibling-session ledger records to the live-session report. */
export async function buildReportWithHistory(deps: ContextDeps): Promise<ContextReport> {
  const report = buildReport(deps);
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

const MAX_ROWS = 20;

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

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};
export const BOARD_HINT = "v cycle view · enter/q/esc close";

function auditRows(audit: McpAudit): SelectItem[] {
  if (audit.servers.length === 0) return [{ value: "none", label: "(no MCP servers active)" }];
  const denom = Math.max(1, audit.totalTokens);
  return audit.servers.map((s) => ({
    value: `srv:${s.server}`,
    label: s.server,
    description: `${fmtTokens(s.tokens)}  ${bar(s.tokens, denom)} ${s.tools} tool(s)`,
  }));
}

function savingsRows(ledger: SavingsLedger): SelectItem[] {
  const denom = Math.max(1, ...ledger.sources.map((s) => s.tokensSaved));
  return ledger.sources.map((s) => ({
    value: `sav:${s.plugin}`,
    label: s.plugin,
    description: s.measured
      ? `${fmtTokens(s.tokensSaved)}  ${bar(s.tokensSaved, denom)} ${s.events} ev`
      : `—  ${s.note ?? ""}`,
  }));
}

function meteredRows(ledger: MeteredLedger): SelectItem[] {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(all subscription — $0 metered)" }];
  return ledger.rows.map((r) => ({
    value: `met:${r.provider}/${r.model}`,
    label: `${r.provider}/${r.model}`,
    description: `${fmtCost(r.cost)}  ↑${fmtTokens(r.input)} ↓${fmtTokens(r.output)} ${r.turns} turn(s)`,
  }));
}

function routingRows(ledger: RoutingLedger): SelectItem[] {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(no provider-reported usage yet)" }];
  return ledger.rows.map((row) => ({
    value: `route:${row.provider}/${row.model}`,
    label: `${row.provider}/${row.model}`,
    description: `${row.requests} request(s)  ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} cache ${fmtTokens(row.cacheRead)} read / ${fmtTokens(row.cacheWrite)} write`,
  }));
}

function historyRows(ledger: HistoryLedger): SelectItem[] {
  if (ledger.rows.length === 0)
    return [{ value: "none", label: "(no persisted ledger entries yet)" }];
  return ledger.rows.slice(-MAX_ROWS).map((row) => ({
    value: `history:${row.day}`,
    label: row.day,
    description: `${row.requests} request(s)  ↑${fmtTokens(row.input)} ↓${fmtTokens(row.output)} cache ${fmtTokens(row.cacheRead)} read / ${fmtTokens(row.cacheWrite)} write · retry ${row.retries.succeeded}/${row.retries.failed}/${row.retries.cancelled}`,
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
  if (view === "spend") {
    return [
      `spend ranking — ${report.turns.length} turns · ${report.subagents.length} subagents`,
      sessionLine(report),
    ];
  }
  if (view === "audit") {
    return [
      `mcp standing surface — ${fmtTokens(report.audit.totalTokens)} · ${report.audit.servers.length} server(s) · ${report.audit.totalTools} tool(s)`,
    ];
  }
  if (view === "savings") {
    return [`savings leaderboard — ${fmtTokens(report.savings.totalTokens)} tokens saved`];
  }
  if (view === "routing") {
    return [
      `token routing — ${report.routing.rows.length} provider/model route(s) · ${report.routing.retries.succeeded} retry recovery`,
    ];
  }
  if (view === "history") return [`token history — ${report.history.rows.length} recorded day(s)`];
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
 * composition → spend → audit → savings → metered → routing in place; composition is
 * the interactive map/legend/preview, the rest are read-only `SelectList`s.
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
    render(width: number): string[] {
      if (view === "composition") return inner.render(width);
      const head = boardHeader(view, report);
      const body = inner.render(width);
      // Framed: the legend goes to the frame footer; standalone: inline it.
      if (hint !== undefined) {
        hint.text = BOARD_HINT;
        return clampLines([...head, ...body], width);
      }
      return clampLines([...head, ...body, BOARD_HINT], width);
    },
    handleInput(data: string): void {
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

export type GetDeps = (pi: ExtensionAPI, ctx: ExtensionContext) => ContextDeps;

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
  // Feature-detect additive 0.1 host support so older compatible hosts keep the entry fallback.
  const snapshotFn = (ctx as Partial<ExtensionContext>).getContextRuntimeSnapshot;
  const snapshot = typeof snapshotFn === "function" ? snapshotFn.call(ctx) : undefined;
  const snapshotItems = (): readonly PromptItem[] | undefined => {
    if (snapshot === undefined) return undefined;
    return carvePrompt(
      snapshot.systemPrompt,
      toPromptSlice(snapshot.systemPromptOptions),
      toToolSlices(
        pi.getAllTools(),
        pi.getActiveTools(),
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
    getAllTools: () => pi.getAllTools(),
    getActiveTools: () => pi.getActiveTools(),
    getEntries: () => ctx.sessionManager.getEntries(),
    getFrozenItems: snapshotItems,
    getContextMessages: () => snapshot?.messages,
    isOAuth,
    costOf,
    readRtkGain,
    getHistoryEntries: () => {
      const manager = ctx.sessionManager as Partial<{
        getSessionDir: () => string;
        getSessionFile: () => string | undefined;
      }>;
      if (typeof manager.getSessionDir !== "function") return Promise.resolve([]);
      return readSessionLedgerHistory(manager.getSessionDir(), {
        excludeSessionFile: manager.getSessionFile?.(),
      });
    },
  };
}

/**
 * rtk's own lifetime savings tally via `rtk gain -f json` (invoked as a CLI,
 * never imported). Any failure degrades to undefined so the row shows unmeasured.
 */
function readRtkGain(): { tokensSaved: number; events: number } | undefined {
  try {
    const out = execFileSync("rtk", ["gain", "-f", "json"], {
      encoding: "utf8",
      timeout: 4000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed: unknown = JSON.parse(out);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const summary = (parsed as Record<string, unknown>)["summary"];
    if (typeof summary !== "object" || summary === null) return undefined;
    const s = summary as Record<string, unknown>;
    const saved = s["total_saved"];
    if (typeof saved !== "number") return undefined;
    const commands = s["total_commands"];
    return { tokensSaved: saved, events: typeof commands === "number" ? commands : 0 };
  } catch {
    return undefined;
  }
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
export function register(pi: ExtensionAPI, getDeps: GetDeps): void {
  pi.registerTool<typeof parameters, ToolDetails | undefined>({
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
      // Fail closed: Pi validates against `parameters`, but never trust raw input.
      if (!Check(parameters, params)) {
        return toolError(
          "context_report: op must be composition|spend|audit|savings|metered|routing|history",
        );
      }
      const report = await buildReportWithHistory(getDeps(pi, ctx));
      const details: ToolDetails = { op: params.op, report };
      const text = expandedText(details);
      return { content: [{ type: "text", text }], details };
    },
  });

  // /tokens is the human command; /context is an alias for the same handler.
  const handler = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    const view = parseView(args);
    const report = await buildReportWithHistory(getDeps(pi, ctx));

    if (ctx.mode !== "tui" || !ctx.hasUI) {
      ctx.ui.notify(renderReportText(report), "info");
      return;
    }

    // Centered floating card: the wide frame lets the composition view
    // lay its map + dotted-leader legend out side-by-side. The frame draws the
    // title on its top rule and the per-view legend on its bottom rule, fed the
    // live hint via the shared ref the board updates on each render.
    const hint: HintRef = { text: BOARD_HINT };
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
        legend: () => [hint.text],
        cancelValue: () => undefined,
      },
      dialog: async () => ctx.ui.notify(renderReportText(report), "info"),
      headless: () => ctx.ui.notify(renderReportText(report), "info"),
    });
  };

  pi.registerCommand("tokens", {
    description:
      "What's eating context now + what's saving it: /tokens [spend|audit|savings|metered|routing]",
    handler,
  });
  pi.registerCommand("context", {
    description:
      "Alias of /tokens — context composition, spend, MCP audit, savings, metered, routing",
    handler,
  });
}

export default function (pi: ExtensionAPI): void {
  register(pi, realDeps);
}

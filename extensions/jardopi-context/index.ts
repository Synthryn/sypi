/**
 * jardopi-context — the /tokens deep-dive.
 *
 * Domain: context. L1 — imports only `../../core/index.ts` + node builtins +
 * typebox + host `@earendil-works/*` peers; never a peer extension (the peer
 * extensions whose savings this folds in — rtk, compaction, toolresult — are
 * read through their persisted signals, never imported). L2 — exactly one
 * `pi.registerTool` (`context_report`, behaviours via an `op:` param) plus the
 * `/tokens` command (with a `/context` alias). L3 — reads session entries, peer
 * state under `~/.pi/agent/jardopi/`, and Pi platform calls only; writes NO
 * on-disk state. No L6 (no provider identity).
 *
 * `/tokens` — one place for what's EATING context now and what's SAVING it over
 * time. Five views:
 *   (a) composition — exact per-item accounting of the context window: the
 *       system prompt carved into semantic items (measure.ts), tools split
 *       system/custom/MCP, and live messages split user / agent text / agent
 *       thinking / agent tool calls / per-tool output (usage.ts). Per-item
 *       tokens are honest chars/4 sums — NEVER rescaled — and the header shows
 *       `ctx.getContextUsage()`'s total verbatim beside them (T-319). Rendered
 *       as a map + dotted-leader legend + Enter content preview (view.ts). The
 *       standing prompt is frozen from `before_agent_start` + the first context
 *       event; a command ctx re-carves fresh via getSystemPromptOptions().
 *   (b) spend ranking — per-turn (folded at user-message boundaries) and
 *       per-subagent token+dollar cost, sorted by cost. Per-turn reuses core
 *       `assistantUsageMessage`/`sessionCost` OAuth-zeroing; per-subagent reads
 *       the already-emitted `jardopi.subagents.complete` entries.
 *   (c) audit — per-MCP-server standing token cost (the ~67k always-there tool
 *       surface), grouped by server from the live tool schemas.
 *   (d) savings — a per-plugin leaderboard folding rtk (its own `rtk gain`
 *       tally), compaction (tool-result truncation), and toolresult (condenser)
 *       savings into one total (rtk-gain style); inclean/slop keep no post-hoc
 *       signal and show as honest unmeasured rows.
 *   (e) metered — the inverse of `sessionCost`'s OAuth-zeroing: the non-zeroed
 *       dollars spent on the turns that fell to a paid provider, per provider.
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
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import {
  assistantUsageMessage,
  boundTheme,
  clampLines,
  mountBoard,
  sessionCost,
  sessionTotals,
  type SessionTotals,
  stateDir,
} from "../../core/index.ts";
import {
  carvePrompt,
  type PromptItem,
  type PromptOptionsSlice,
  type ToolSlice,
} from "./measure.ts";
import { classifyUsage, fmtTokens, mcpServerOf, type UsageSnapshot } from "./usage.ts";
import {
  createUsageView,
  type Fg,
  type HintRef,
  renderUsageLines,
  usageHeaderLine,
} from "./view.ts";

// Historically part of this module's surface; now owned by usage.ts.
export { fmtPercent, fmtTokens, mcpServerOf } from "./usage.ts";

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

// ── view (a): composition — exact per-item accounting (T-319) ────────────────

/**
 * Live capture: `before_agent_start` prepares an owned options slice, the first
 * context event freezes the carved prompt items, and every context event keeps
 * the latest provider-bound messages for classification.
 */
export interface CaptureState {
  pending:
    | { slice: PromptOptionsSlice; toolSnippets: Record<string, string> | undefined }
    | undefined;
  /** Prompt items frozen at the first context event after a prepare. */
  frozenItems: readonly PromptItem[] | undefined;
  /** Latest provider-bound messages seen on a context event. */
  lastMessages: readonly unknown[] | undefined;
}

/** Fresh, empty capture state. */
export function createCaptureState(): CaptureState {
  return { pending: undefined, frozenItems: undefined, lastMessages: undefined };
}

/** Owned measurement slice of Pi's BuildSystemPromptOptions. */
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

/** Snapshot the active tool surface with provenance and payload definitions. */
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
 * The composition snapshot. A command ctx exposes getSystemPromptOptions(), so
 * carve the live prompt fresh; otherwise fall back to the frozen first-turn
 * capture, and degrade to a marker-less carve when neither exists. Messages
 * prefer the provider-bound context-event capture over raw session entries.
 * Per-item sums stay honest; the host total rides along verbatim.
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
 * Per-MCP-server standing token cost: the schema (name + description + params)
 * of every tool a server puts on the model's surface, grouped by server and
 * summed as chars/4. This is the "always-there" audit — tokens spent before the
 * model does anything — ranked so the heaviest server is obvious. Sorted by
 * tokens desc, name-tie-broken.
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

// ── view (d): savings leaderboard (rtk-gain style) ───────────────────────────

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

/** jardopi-compaction's tool-result truncation marker core: `[N chars truncated]`. */
const TRUNCATION_MARKER = /\[(\d+) chars truncated\]/g;
/** jardopi-toolresult's condensation marker stub id: `unfold(op:"retrieve", id:"<id>")`. */
const STASH_MARKER = /unfold\(op:"retrieve",\s*id:"([0-9a-f]{12})"\)/g;

/**
 * Every leaf string across the session entries. The char-based savings scanners
 * read markers the peer extensions left in the persisted transcript, so this
 * flattens whatever shape an entry has (message content is sometimes a string,
 * sometimes nested blocks) into the raw strings to scan. Depth-bounded so a
 * pathological entry can't spin.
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

/** Chars trimmed by jardopi-compaction's tool-result truncation, summed → tokens. */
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
 * Chars saved by jardopi-toolresult's condensers: for every condensation marker
 * in the transcript, the stashed original's size minus the condensed block that
 * still carries the marker. `stashChars(id)` returns the original's char count
 * (undefined when the stash was pruned past its TTL). `measured` is true once any
 * stash resolves — an events count with `measured:false` means everything was
 * pruned, so the token figure understates.
 */
export function toolresultSavings(
  strings: readonly string[],
  stashChars: (id: string) => number | undefined,
): { tokensSaved: number; events: number; measured: boolean } {
  let chars = 0;
  let events = 0;
  let measured = false;
  for (const s of strings) {
    for (const m of s.matchAll(STASH_MARKER)) {
      const id = m[1];
      if (id === undefined) continue;
      events += 1;
      const original = stashChars(id);
      if (original === undefined) continue;
      measured = true;
      chars += Math.max(0, original - s.length);
    }
  }
  return { tokensSaved: Math.round(chars / CHARS_PER_TOKEN), events, measured };
}

export interface SavingsInput {
  entries: readonly unknown[];
  stashChars: (id: string) => number | undefined;
  /** rtk's own lifetime tally (`rtk gain`), or undefined when rtk/gain is unavailable. */
  rtk: { tokensSaved: number; events: number } | undefined;
}

/**
 * The unified savings receipt: one row per plugin, folded into a single total
 * (rtk-gain style). rtk reports a lifetime tally from its own store; compaction
 * and toolresult are measured from this session's transcript; inclean and slop
 * keep no post-hoc signal, so they appear as honest unmeasured rows rather than a
 * fabricated number. Sorted measured-first, then by tokens saved.
 */
export function buildSavings(input: SavingsInput): SavingsLedger {
  const strings = collectStrings(input.entries);
  const compaction = compactionSavings(strings);
  const toolresult = toolresultSavings(strings, input.stashChars);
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
      measured: toolresult.measured,
      scope: "session",
      note:
        toolresult.events > 0 && !toolresult.measured ? "condensed; originals pruned" : "condenser",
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

/**
 * Per-provider spend on the turns that fell to a PAID provider — the inverse of
 * core `sessionCost`, which zeroes subscription (OAuth) turns. Any assistant turn
 * whose provider/model is NOT OAuth is metered: grouped by provider+model,
 * summing `usage.cost.total` and tokens. Subscription turns are dropped. Sorted
 * by cost desc.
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

// ── formatting helpers (local; L1 — fmtTokens lives in usage.ts) ────────────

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
  /** Char count of a toolresult stash by stub id, or undefined when pruned/missing. */
  readStashChars: (id: string) => number | undefined;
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

/** Compose the full context report from injected deps. */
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
    savings: buildSavings({ entries, stashChars: deps.readStashChars, rtk: deps.readRtkGain() }),
    metered: meteredSpend(entries, deps.isOAuth),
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
  ].join("\n");
}

// ── Convention-A board ───────────────────────────────────────────────────────

export type ContextView = "composition" | "spend" | "audit" | "savings" | "metered";

/** Order the board's `v` key cycles through. */
const VIEW_CYCLE: readonly ContextView[] = ["composition", "spend", "audit", "savings", "metered"];

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};
export const BOARD_HINT = "v cycle view · enter/esc close";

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
  return [`metered spend — ${fmtCost(report.metered.total)} on paid providers`];
}

/** Board rows for a SelectList view (composition mounts its own component). */
function viewRows(view: Exclude<ContextView, "composition">, report: ContextReport): SelectItem[] {
  if (view === "spend") return spendRows(report.turns, report.subagents);
  if (view === "audit") return auditRows(report.audit);
  if (view === "savings") return savingsRows(report.savings);
  return meteredRows(report.metered);
}

/**
 * The /tokens board (Convention A, anchored — never a fullscreen overlay). `v`
 * cycles composition → spend → audit → savings → metered in place. The
 * composition view is the interactive map/legend/preview component (view.ts) —
 * ↑↓ move, Enter previews, Esc closes. The other views stay read-only
 * `SelectList`s where Enter and Esc both dismiss (the rows already carry the
 * per-row detail; they are the ranking, not a gateway to a chat re-print).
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

// ── the one tool (L2) ────────────────────────────────────────────────────────

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("composition"),
      Type.Literal("spend"),
      Type.Literal("audit"),
      Type.Literal("savings"),
      Type.Literal("metered"),
    ],
    {
      description:
        "composition = context-window breakdown · spend = per-turn/per-subagent cost · " +
        "audit = per-MCP-server standing token cost · savings = per-plugin savings leaderboard · " +
        "metered = per-provider spend on paid (non-subscription) turns",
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

function isToolDetails(value: unknown): value is ToolDetails {
  if (typeof value !== "object" || value === null) return false;
  const op = (value as Record<string, unknown>)["op"];
  return typeof op === "string" && (VIEW_CYCLE as readonly string[]).includes(op);
}

function collapsedSummary(details: ToolDetails): string {
  const r = details.report;
  if (details.op === "composition") return usageHeaderLine(r.usage);
  if (details.op === "spend") {
    const top = r.turns[0];
    return `spend: ${r.turns.length} turns · ${r.subagents.length} subagents${top !== undefined ? ` · top ${fmtCost(top.cost)}` : ""}`;
  }
  if (details.op === "audit") {
    return `mcp surface: ${fmtTokens(r.audit.totalTokens)} · ${r.audit.servers.length} server(s)`;
  }
  if (details.op === "savings") {
    const measured = r.savings.sources.filter((s) => s.measured).length;
    return `saved: ${fmtTokens(r.savings.totalTokens)} across ${measured} source(s)`;
  }
  return `metered: ${fmtCost(r.metered.total)} · ${r.metered.rows.length} paid model(s)`;
}

function expandedText(details: ToolDetails): string {
  const r = details.report;
  if (details.op === "composition") return renderUsageLines(r.usage).join("\n");
  if (details.op === "spend") {
    return [sessionLine(r), "", ...renderSpendLines(r.turns, r.subagents)].join("\n");
  }
  if (details.op === "audit") return renderAuditLines(r.audit).join("\n");
  if (details.op === "savings") return renderSavingsLines(r.savings).join("\n");
  return renderMeteredLines(r.metered).join("\n");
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

export type GetDeps = (
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  capture: CaptureState,
) => ContextDeps;

/** Real deps from a live pi + ctx + the register-owned capture state. */
function realDeps(pi: ExtensionAPI, ctx: ExtensionContext, capture: CaptureState): ContextDeps {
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
    cwd: ctx.cwd,
    getContextUsage: () => ctx.getContextUsage(),
    getSystemPrompt: () => ctx.getSystemPrompt(),
    getSystemPromptOptions: typeof optionsFn === "function" ? optionsFn.bind(ctx) : undefined,
    getAllTools: () => pi.getAllTools(),
    getActiveTools: () => pi.getActiveTools(),
    getEntries: () => ctx.sessionManager.getEntries(),
    getFrozenItems: () => capture.frozenItems,
    getContextMessages: () => capture.lastMessages,
    isOAuth,
    costOf,
    readRtkGain,
    readStashChars,
  };
}

/**
 * rtk's own lifetime savings tally via `rtk gain -f json`. A short synchronous
 * probe (rtk is local + fast); any failure — rtk absent, non-JSON, timeout —
 * degrades to undefined so the savings row shows unmeasured rather than throwing.
 * L1: rtk is invoked as its CLI, never imported.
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

/**
 * Char size of a jardopi-toolresult stash by stub id, from its on-disk file
 * under `~/.pi/agent/jardopi/toolresult/` (the original before condensation).
 * The byte size is a close chars/4-grade proxy for the original length; undefined
 * when the stash was pruned past its TTL or the id is unknown. L3: read-only.
 */
function readStashChars(id: string): number | undefined {
  try {
    return statSync(join(stateDir("toolresult"), `${id}.json`)).size;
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
  return "composition";
}

/**
 * Wire the capture events, the `context_report` tool, and the `/tokens` command
 * (with `/context` alias) via an injected deps factory. The standing-prompt
 * snapshot is frozen from `before_agent_start` (owned options slice) plus the
 * first context event (final system prompt + active tool surface); every later
 * context event only refreshes the provider-bound message capture.
 */
export function register(pi: ExtensionAPI, getDeps: GetDeps): void {
  const capture = createCaptureState();

  pi.on("before_agent_start", (event): void => {
    if (capture.frozenItems !== undefined) return;
    const options = event.systemPromptOptions;
    capture.pending = {
      slice: toPromptSlice(options),
      toolSnippets: options.toolSnippets === undefined ? undefined : { ...options.toolSnippets },
    };
  });

  pi.on("context", (event, ctx): void => {
    capture.lastMessages = [...event.messages];
    if (capture.frozenItems !== undefined || capture.pending === undefined) return;
    capture.frozenItems = carvePrompt(
      ctx.getSystemPrompt(),
      capture.pending.slice,
      toToolSlices(pi.getAllTools(), pi.getActiveTools(), capture.pending.toolSnippets),
    );
    capture.pending = undefined;
  });

  pi.registerTool<typeof parameters, ToolDetails | undefined>({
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
      "paid (non-subscription) turns.",
    parameters,
    execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ToolResult> {
      // Fail closed: Pi validates against `parameters`, but never trust raw input.
      if (!Check(parameters, params)) {
        return Promise.resolve(
          toolError("context_report: op must be composition|spend|audit|savings|metered"),
        );
      }
      const report = buildReport(getDeps(pi, ctx, capture));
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

  // /tokens is the human command (Jarod's chosen name); /context is a
  // backward-compat alias for the same handler — this command absorbed /context.
  const handler = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
    const view = parseView(args);
    const report = buildReport(getDeps(pi, ctx, capture));

    if (ctx.mode !== "tui" || !ctx.hasUI) {
      ctx.ui.notify(renderReportText(report), "info");
      return;
    }

    // Centered floating card (T-346): the wide frame lets the composition view
    // lay its map + dotted-leader legend out side-by-side. The frame draws the
    // title on its top rule and the per-view legend on its bottom rule, fed the
    // live hint via the shared ref the board updates on each render.
    const hint: HintRef = { text: BOARD_HINT };
    await mountBoard<void>(
      ctx,
      (done) =>
        createContextBoard(
          view,
          report,
          getSelectListTheme(),
          boundTheme(ctx.ui.theme).fg,
          () => done(),
          hint,
        ),
      { height: "centered", title: "tokens", legend: () => [hint.text] },
    );
  };

  pi.registerCommand("tokens", {
    description:
      "What's eating context now + what's saving it: /tokens [spend|audit|savings|metered]",
    handler,
  });
  pi.registerCommand("context", {
    description: "Alias of /tokens — context composition, spend, MCP audit, savings, metered",
    handler,
  });
}

export default function (pi: ExtensionAPI): void {
  register(pi, realDeps);
}

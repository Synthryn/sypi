import { assistantUsageMessage } from "@synthryn/sypi-coding-agent/extension-api";
import type { BuildSystemPromptOptions, ToolInfo } from "@synthryn/sypi-coding-agent/extension-api";
import { carvePrompt, type PromptOptionsSlice, type ToolSlice } from "./measure.ts";
import type { ContextDeps } from "./report.ts";
import { classifyUsage, mcpServerOf, type UsageSnapshot } from "./usage.ts";

// ── cross-extension coupling (re-declared, never imported) ───────────────────

/**
 * Session-entry customType owned by sypi-subagents (`usage.ts`
 * COMPLETION_ENTRY), re-declared and narrowed structurally since extensions
 * can't import each other. Keep byte-identical with core/subagents/usage.ts.
 */
const SUBAGENT_COMPLETION_ENTRY = "sypi.subagents.complete";

const CHARS_PER_TOKEN = 4;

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

export function tokensTotal(row: { input: number; output: number; cacheRead: number }): number {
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

function toolDefChars(tool: ToolInfo): number {
  let chars = tool.name.length + tool.description.length;
  try {
    chars += JSON.stringify(tool.parameters ?? {}).length;
  } catch {
    // circular / non-serialisable params — name+description is enough of an estimate
  }
  return chars;
}

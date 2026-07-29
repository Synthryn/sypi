/**
 * sypi-budget: preflight token budgeting and prefix-cache accounting.
 *
 * Registers one command and no model-facing tool. A tool schema here would cost
 * prefix tokens on every request forever to expose accounting the model never
 * asks for — exactly the spend this domain exists to bound.
 *
 * The `context` hook is the only live seam: it sees the assembled request
 * before it is sent, which is where a preflight estimate is worth anything.
 * Everything it computes is in-memory and per session.
 */
import { createHash } from "node:crypto";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { Component, SelectItem, SelectListLayoutOptions } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { assistantUsageMessage, mountBoard } from "../../core/index.ts";
import { ConversationLedger, planPrefix, type PrefixPlan } from "./budget.ts";
import { type BudgetConfig, DEFAULT_BUDGET_CONFIG, readBudgetConfig } from "./config.ts";
import { EstimatorDrift, formatDrift } from "./drift.ts";
import {
  formatInvalidationReceipt,
  type InvalidationId,
  priceInvalidation,
  type SegmentSizes,
} from "./invalidation.ts";
import { carveSources, type ToolSlice } from "./sources.ts";
import {
  estimateTokens,
  PREFIX_AGGREGATE_BOUND,
  type TokenizerFamily,
  tokenizerFamily,
  worstCaseTokens,
} from "./tokenizer.ts";

const BOARD_MAX_VISIBLE = 14;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 34,
};
const BOARD_HINT = "enter/q/esc close";
const MAX_INVALIDATION_LOG = 20;

export interface BudgetDeps {
  readConfig?: (cwd: string) => BudgetConfig;
}

interface PrefixFingerprint {
  readonly model: string;
  readonly tools: string;
  readonly toolNames: string;
  readonly system: string;
}

interface LoggedInvalidation {
  readonly line: string;
  readonly tokens: number;
}

/** Everything the board renders, rebuilt from live state on each open. */
interface BudgetState {
  family: TokenizerFamily;
  sizes: SegmentSizes;
  plan: PrefixPlan | undefined;
  ledger: ConversationLedger | undefined;
  invalidations: LoggedInvalidation[];
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as unknown[])
    .map((part) => {
      if (typeof part !== "object" || part === null) return "";
      const text = (part as Record<string, unknown>)["text"];
      return typeof text === "string" ? text : "";
    })
    .join("\n");
}

function adaptTools(raw: readonly unknown[]): ToolSlice[] {
  const out: ToolSlice[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const name = record["name"];
    if (typeof name !== "string") continue;
    const description = record["description"];
    const guidelinesRaw = record["promptGuidelines"];
    out.push({
      name,
      description: typeof description === "string" ? description : "",
      parametersJson: JSON.stringify(record["parameters"] ?? null),
      guidelines: Array.isArray(guidelinesRaw)
        ? (guidelinesRaw as unknown[]).filter((g): g is string => typeof g === "string")
        : [],
    });
  }
  return out;
}

/** Feature-detected host calls — a version bump must degrade, never throw. */
function systemPromptOf(ctx: ExtensionContext): string {
  const fn = (ctx as { getSystemPrompt?: unknown }).getSystemPrompt;
  if (typeof fn !== "function") return "";
  const value: unknown = fn.call(ctx);
  return typeof value === "string" ? value : "";
}

function allToolsOf(pi: ExtensionAPI): readonly unknown[] {
  const fn = (pi as { getAllTools?: unknown }).getAllTools;
  if (typeof fn !== "function") return [];
  const value: unknown = fn.call(pi);
  return Array.isArray(value) ? (value as unknown[]) : [];
}

function modelOf(ctx: ExtensionContext): { id: string; inputUsd: number | undefined } {
  const model = (ctx as { model?: unknown }).model;
  if (typeof model !== "object" || model === null) return { id: "", inputUsd: undefined };
  const record = model as Record<string, unknown>;
  const id = typeof record["id"] === "string" ? record["id"] : "";
  const cost = record["cost"];
  const input =
    typeof cost === "object" && cost !== null
      ? (cost as Record<string, unknown>)["input"]
      : undefined;
  return { id, inputUsd: typeof input === "number" ? input : undefined };
}

/**
 * Name the invalidation from a fingerprint diff. Model first (it scopes the
 * whole cache), then tools, then system — the same precedence the provider's
 * prefix match uses.
 */
export function classifyChange(
  previous: PrefixFingerprint,
  current: PrefixFingerprint,
): InvalidationId | undefined {
  if (previous.model !== current.model) return "model-change";
  if (previous.tools !== current.tools) {
    if (previous.toolNames === current.toolNames) return "mcp-server-reconnected";
    if (previous.system !== current.system) return "reload";
    const before = new Set(previous.toolNames.split("\n"));
    const added = current.toolNames.split("\n").filter((name) => !before.has(name));
    const server = added.find((name) => name.includes("__"));
    return server === undefined ? "dynamic-tool-registered" : "mcp-server-added";
  }
  if (previous.system !== current.system) return "reload";
  return undefined;
}

function planRows(state: BudgetState): SelectItem[] {
  const plan = state.plan;
  if (plan === undefined) return [{ value: "none", label: "(prefix not sealed yet)" }];
  const rows: SelectItem[] = plan.decisions.map((decision) => ({
    value: `src:${decision.sourceId}`,
    label: decision.label,
    description: `${decision.outcome} · ${decision.cost} worst-case · ${decision.reason}`,
  }));
  rows.unshift({
    value: "plan:total",
    label: "prefix",
    description: `${plan.estimate} estimated, ${plan.spent} worst-case of ${plan.budget} budget${plan.overflow > 0 ? ` · over by ${plan.overflow}` : ""}`,
  });
  return rows;
}

function windowRows(state: BudgetState): SelectItem[] {
  const ledger = state.ledger;
  if (ledger === undefined) return [];
  return [
    {
      value: "win:resident",
      label: "conversation window",
      description: `${ledger.resident()} resident worst-case tokens, ${Math.max(ledger.headroom(), 0)} headroom, ${(ledger.pressure() * 100).toFixed(0)}% full`,
    },
    {
      value: "win:request",
      label: "next request",
      description: `${ledger.requestTokens()} worst-case tokens including the sealed prefix`,
    },
  ];
}

function boardRows(state: BudgetState, drift: EstimatorDrift): SelectItem[] {
  const rows = [...planRows(state), ...windowRows(state)];
  const report = drift.report(state.family);
  rows.push({
    value: "drift",
    label: "estimator",
    description:
      formatDrift(report) ??
      `${state.family} preflight estimate, prefix bound ${(PREFIX_AGGREGATE_BOUND * 100).toFixed(0)}% - no provider counts yet`,
  });
  for (const [index, entry] of state.invalidations.entries()) {
    rows.push({
      value: `inv:${index}`,
      label: "cache rewrite",
      description: entry.line,
    });
  }
  return rows;
}

export function registerBudget(pi: ExtensionAPI, deps: BudgetDeps = {}): void {
  const readConfig = deps.readConfig ?? readBudgetConfig;
  const drift = new EstimatorDrift();

  let config: BudgetConfig = DEFAULT_BUDGET_CONFIG;
  let fingerprint: PrefixFingerprint | undefined;
  let pendingEstimate: number | undefined;
  let seenUsage = 0;
  const state: BudgetState = {
    family: "claude",
    sizes: { tools: 0, system: 0, messages: 0 },
    plan: undefined,
    ledger: undefined,
    invalidations: [],
  };

  const announce = (
    ctx: ExtensionContext,
    id: InvalidationId,
    inputUsd: number | undefined,
  ): void => {
    const receipt = priceInvalidation(id, state.sizes, inputUsd);
    const line = formatInvalidationReceipt(receipt);
    state.invalidations.unshift({ line, tokens: receipt.tokens });
    if (state.invalidations.length > MAX_INVALIDATION_LOG) state.invalidations.pop();
    if (config.announce) ctx.ui.notify(line, "warning");
  };

  pi.on("session_start", (_event, ctx) => {
    config = readConfig(ctx.cwd);
    fingerprint = undefined;
    state.plan = undefined;
    state.ledger = undefined;
    state.invalidations = [];
    drift.reset();
    seenUsage = 0;
  });

  pi.on("context", (event, ctx) => {
    const model = modelOf(ctx);
    const family = tokenizerFamily(model.id);
    const systemPrompt = systemPromptOf(ctx);
    const tools = adaptTools(allToolsOf(pi));

    const toolText = tools
      .map((tool) => `${tool.name}\n${tool.description}\n${tool.parametersJson}`)
      .join("\n");
    const messages = (event.messages as readonly unknown[]).map((entry) => {
      if (typeof entry !== "object" || entry === null) return "";
      return messageText((entry as Record<string, unknown>)["content"]);
    });

    state.family = family;
    state.sizes = {
      tools: estimateTokens(toolText, family),
      system: estimateTokens(systemPrompt, family),
      messages: messages.reduce((sum, text) => sum + estimateTokens(text, family), 0),
    };

    const current: PrefixFingerprint = {
      model: model.id,
      tools: hash(toolText),
      toolNames: tools
        .map((tool) => tool.name)
        .toSorted()
        .join("\n"),
      system: hash(systemPrompt),
    };

    if (fingerprint === undefined) {
      // First assembly of the session: seal the prefix and record the plan.
      state.plan = planPrefix(
        carveSources({ systemPrompt, tools, family, values: config.values }),
        config.prefixTokens,
      );
      state.ledger = new ConversationLedger(
        { limit: config.conversationTokens, reserveOutput: config.reserveOutputTokens },
        state.plan.spent,
      );
      if (state.plan.overflow > 0 && config.announce) {
        ctx.ui.notify(
          `budget: required prefix sources exceed the budget by ${state.plan.overflow} tokens - raise budget.prefixTokens`,
          "warning",
        );
      }
    } else {
      const cause = classifyChange(fingerprint, current);
      if (cause !== undefined) announce(ctx, cause, model.inputUsd);
    }
    fingerprint = current;

    // Cumulative, not per-turn: every message stays resident and is re-sent on
    // every later request until compaction releases it.
    const ledger = state.ledger;
    if (ledger !== undefined) {
      ledger.release(ledger.ranked().map((item) => item.id));
      messages.forEach((text, index) => {
        const estimate = estimateTokens(text, family);
        ledger.append({
          id: `msg:${index}`,
          kind: "message",
          worstCase: worstCaseTokens(estimate, family),
        });
      });
    }

    pendingEstimate = state.sizes.tools + state.sizes.system + state.sizes.messages;
    return undefined;
  });

  pi.on("turn_end", (_event, ctx) => {
    const estimated = pendingEstimate;
    pendingEstimate = undefined;
    if (estimated === undefined) return;

    const entries = ctx.sessionManager.getEntries();
    let reported: number | undefined;
    let count = 0;
    for (const entry of entries) {
      const usage = assistantUsageMessage(entry);
      if (usage === undefined) continue;
      count += 1;
      if (count <= seenUsage) continue;
      const input = usage.usage["input"];
      const cacheRead = usage.usage["cacheRead"];
      const cacheWrite = usage.usage["cacheWrite"];
      // Provider input accounting splits across cached and uncached tokens; the
      // estimate covers all of them, so reconcile against the sum.
      const total =
        (typeof input === "number" ? input : 0) +
        (typeof cacheRead === "number" ? cacheRead : 0) +
        (typeof cacheWrite === "number" ? cacheWrite : 0);
      if (total > 0) reported = total;
    }
    seenUsage = count;
    if (reported !== undefined) drift.record({ family: state.family, estimated, reported });
  });

  pi.on("session_compact", (_event, ctx) => {
    announce(ctx, "compaction", modelOf(ctx).inputUsd);
  });

  pi.registerCommand("budget", {
    description: "Prefix budget, cumulative conversation window, and prompt-cache rewrites",
    handler: async (_args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const rows = boardRows(state, drift);
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify(
          rows.map((row) => `${row.label}: ${row.description ?? ""}`).join("\n"),
          "info",
        );
        return;
      }
      await mountBoard<void>(
        ctx,
        (done): Component => {
          const list = new SelectList(rows, BOARD_MAX_VISIBLE, getSelectListTheme(), BOARD_LAYOUT);
          list.onSelect = (): void => done();
          list.onCancel = (): void => done();
          return list;
        },
        { height: "centered", title: "budget", legend: () => [BOARD_HINT] },
      );
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerBudget(pi);
}

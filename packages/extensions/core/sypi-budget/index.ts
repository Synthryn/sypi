/**
 * sypi-budget: preflight token budgeting and prefix-cache accounting.
 *
 * Registers one command and no model-facing tool. A tool schema here would cost
 * prefix tokens on every request forever to expose accounting the model never
 * asks for — exactly the spend this domain exists to bound.
 *
 * Two live seams. The `context` hook sees the assembled request before it is
 * sent, which is where a preflight estimate is worth anything; `turn_end` sees
 * the provider's own numbers afterwards, which is the only place an estimate can
 * be checked and a cache state can be told apart from a guess. Everything they
 * compute is in-memory and per session.
 */
import { createHash } from "node:crypto";
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  assistantUsageMessage,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { Component } from "@synthryn/sypi-tui";

import {
  countTokens,
  estimateTokens,
  type TokenCount,
  type TokenizerFamily,
  worstCaseTokens,
} from "@synthryn/sypi-ai";
import { type BudgetBoard, type BudgetState, buildBudgetBoard, reportText } from "./board.ts";
import { type BreakpointPlan, planBreakpoints, type RequestShape } from "./breakpoints.ts";
import { ConversationLedger, planPrefix, type PrefixPlan, type ResidentItem } from "./budget.ts";
import { CacheHistory, classifyCache, formatCacheVerdict, isNotable } from "./cachestate.ts";
import {
  type BudgetConfig,
  type CacheAnnounce,
  DEFAULT_BUDGET_CONFIG,
  readBudgetConfig,
} from "./config.ts";
import { EstimatorDrift } from "./drift.ts";
import {
  formatInvalidationReceipt,
  type InvalidationId,
  priceInvalidation,
  type SegmentSizes,
} from "./invalidation.ts";
import { carveSources, type ToolSlice } from "./sources.ts";

const MAX_INVALIDATION_LOG = 20;
const BOARD_ROWS = 14;

export interface BudgetDeps {
  readConfig?: (ctx: Pick<ExtensionContext, "readScopedSettings">) => BudgetConfig;
}

interface PrefixFingerprint {
  readonly model: string;
  readonly tools: string;
  readonly toolNames: string;
  readonly system: string;
}

/** Live per-session accounting, rebuilt on every assembled request. */
interface LiveState {
  count: TokenCount;
  sizes: SegmentSizes;
  measuredPrefix: number;
  plan: PrefixPlan | undefined;
  ledger: ConversationLedger | undefined;
  breakpoints: BreakpointPlan | undefined;
  rewrites: string[];
}

function registrationBudgetConfig(api: ExtensionAPI): BudgetConfig {
  return readBudgetConfig({
    readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
  });
}

function numericChoices(current: number, defaults: readonly number[]): string[] {
  return [...new Set([...defaults, current])].map((value) => String(value));
}

function updateBudgetNumber(
  ctx: ExtensionCommandContext,
  key: string,
  value: string,
  minimum = 0,
  maximum = Number.POSITIVE_INFINITY,
): void {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) return;
  ctx.updateScopedSettings("budget", (current) => ({ ...current, [key]: number }));
}

function registerBudgetSettings(api: ExtensionAPI): void {
  if (typeof api.registerSettingsRow !== "function") return;
  api.registerSettingsRow({
    id: "extension-budget-prefix-tokens",
    tab: "context",
    group: "context budget",
    label: "sealed prefix budget",
    description: "worst-case tokens reserved for the stable prompt prefix",
    currentValue: () => String(registrationBudgetConfig(api).prefixTokens),
    values: numericChoices(registrationBudgetConfig(api).prefixTokens, [16_000, 32_000, 64_000]),
    change: (value, ctx): void => updateBudgetNumber(ctx, "prefixTokens", value),
  });
  api.registerSettingsRow({
    id: "extension-budget-conversation-tokens",
    tab: "context",
    group: "context budget",
    label: "conversation budget",
    description: "worst-case tokens retained in the live conversation window",
    currentValue: () => String(registrationBudgetConfig(api).conversationTokens),
    values: numericChoices(
      registrationBudgetConfig(api).conversationTokens,
      [60_000, 120_000, 200_000],
    ),
    change: (value, ctx): void => updateBudgetNumber(ctx, "conversationTokens", value),
  });
  api.registerSettingsRow({
    id: "extension-budget-reserve-output",
    tab: "context",
    group: "context budget",
    label: "reserved output tokens",
    description: "tokens held back for the model reply before context release",
    currentValue: () => String(registrationBudgetConfig(api).reserveOutputTokens),
    values: numericChoices(
      registrationBudgetConfig(api).reserveOutputTokens,
      [4_000, 8_000, 16_000],
    ),
    change: (value, ctx): void => updateBudgetNumber(ctx, "reserveOutputTokens", value),
  });
  api.registerSettingsRow({
    id: "extension-budget-pressure",
    tab: "context",
    group: "context budget",
    label: "compaction pressure",
    description: "window fill ratio that asks the budget release valve to compact",
    currentValue: () => String(registrationBudgetConfig(api).compactAtPressure),
    values: numericChoices(
      registrationBudgetConfig(api).compactAtPressure,
      [0.75, 0.85, 0.9, 0.95],
    ),
    change: (value, ctx): void => updateBudgetNumber(ctx, "compactAtPressure", value, 0, 1),
  });
  api.registerSettingsRow({
    id: "extension-budget-auto-compact",
    tab: "context",
    group: "context budget",
    label: "automatic budget compaction",
    description: "open the release valve automatically when context pressure is reached",
    currentValue: () => String(registrationBudgetConfig(api).autoCompact),
    values: ["true", "false"],
    change: (value, ctx): void => {
      if (value === "true" || value === "false") {
        ctx.updateScopedSettings("budget", (current) => ({
          ...current,
          autoCompact: value === "true",
        }));
      }
    },
  });
  api.registerSettingsRow({
    id: "extension-budget-cache-announcements",
    tab: "context",
    group: "cache accounting",
    label: "cache receipts",
    description: "when prompt-cache state changes appear in the session",
    currentValue: () => registrationBudgetConfig(api).announceCache,
    values: ["never", "changes", "always"],
    change: (value, ctx): void => {
      if (value === "never" || value === "changes" || value === "always") {
        ctx.updateScopedSettings("budget", (current) => ({ ...current, announceCache: value }));
      }
    },
  });
  api.registerSettingsRow({
    id: "extension-budget-announcements",
    tab: "context",
    group: "cache accounting",
    label: "budget receipts",
    description: "show a receipt when a prefix invalidation changes the spend estimate",
    currentValue: () => String(registrationBudgetConfig(api).announce),
    values: ["true", "false"],
    change: (value, ctx): void => {
      if (value === "true" || value === "false") {
        ctx.updateScopedSettings("budget", (current) => ({
          ...current,
          announce: value === "true",
        }));
      }
    },
  });
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/**
 * Every byte of a message that costs tokens, not just its prose. Thinking
 * blocks, tool arguments and tool results are re-sent in full on every later
 * request, so counting only `text` understates a tool-heavy window badly.
 */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as unknown[])
    .map((part) => {
      if (typeof part === "string") return part;
      if (typeof part !== "object" || part === null) return "";
      const record = part as Record<string, unknown>;
      const pieces: string[] = [];
      for (const key of ["text", "thinking", "content", "output"]) {
        const value = record[key];
        if (typeof value === "string") pieces.push(value);
        else if (Array.isArray(value)) pieces.push(messageText(value));
      }
      const args = record["arguments"] ?? record["input"];
      if (typeof args === "string") pieces.push(args);
      else if (args !== undefined) pieces.push(JSON.stringify(args));
      return pieces.join("\n");
    })
    .join("\n");
}

/** What a resident item is, for the ranked release plan compaction reads. */
function messageKind(entry: Record<string, unknown>): ResidentItem["kind"] {
  const role = entry["role"];
  if (role === "toolResult") return "tool-result";
  if (role === "user" || role === "assistant") return "message";
  return "other";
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

function allToolsOf(api: ExtensionAPI): readonly unknown[] {
  const fn = (api as { getAllTools?: unknown }).getAllTools;
  if (typeof fn !== "function") return [];
  const value: unknown = fn.call(api);
  return Array.isArray(value) ? (value as unknown[]) : [];
}

/**
 * Estimate of the live post-compaction conversation: the summary entry plus
 * every kept message. That is what the next request re-pays after the reset —
 * the replaced history is gone and costs nothing, so pricing the rewrite at
 * the pre-compaction window would overstate it.
 */
function contextEstimate(ctx: ExtensionContext, family: TokenizerFamily): number | undefined {
  const manager = (ctx as { sessionManager?: unknown }).sessionManager;
  if (typeof manager !== "object" || manager === null) return undefined;
  const fn = (manager as { buildContextEntries?: unknown }).buildContextEntries;
  if (typeof fn !== "function") return undefined;
  const entries: unknown = fn.call(manager);
  if (!Array.isArray(entries)) return undefined;
  let total = 0;
  for (const entry of entries as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const summary = record["summary"];
    if (record["type"] === "compaction" && typeof summary === "string") {
      total += estimateTokens(summary, family);
      continue;
    }
    const message = record["message"];
    if (typeof message !== "object" || message === null) continue;
    total += estimateTokens(messageText((message as Record<string, unknown>)["content"]), family);
  }
  return total;
}

interface ModelInfo {
  readonly id: string;
  readonly inputUsd: number | undefined;
  /** Subscription auth, which spends an extra breakpoint on the identity block. */
  readonly oauth: boolean;
  /** The provider accepts cache markers on tool definitions. */
  readonly toolsCacheable: boolean;
}

/** Subscription auth, asked of the host's registry when it exposes the answer. */
function usesOAuth(ctx: ExtensionContext, model: unknown): boolean {
  const registry = (ctx as { modelRegistry?: unknown }).modelRegistry;
  if (typeof registry !== "object" || registry === null) return false;
  const fn = (registry as { isUsingOAuth?: unknown }).isUsingOAuth;
  if (typeof fn !== "function") return false;
  try {
    return fn.call(registry, model) === true;
  } catch {
    return false;
  }
}

function modelOf(ctx: ExtensionContext): ModelInfo {
  const model = (ctx as { model?: unknown }).model;
  if (typeof model !== "object" || model === null) {
    return { id: "", inputUsd: undefined, oauth: false, toolsCacheable: true };
  }
  const record = model as Record<string, unknown>;
  const id = typeof record["id"] === "string" ? record["id"] : "";
  const cost = record["cost"];
  const input =
    typeof cost === "object" && cost !== null
      ? (cost as Record<string, unknown>)["input"]
      : undefined;
  const compat = record["compat"];
  const toolsFlag =
    typeof compat === "object" && compat !== null
      ? (compat as Record<string, unknown>)["supportsCacheControlOnTools"]
      : undefined;
  return {
    id,
    inputUsd: typeof input === "number" ? input : undefined,
    oauth: usesOAuth(ctx, model),
    toolsCacheable: typeof toolsFlag === "boolean" ? toolsFlag : true,
  };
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

/** Whether a cache verdict is loud enough to interrupt under this setting. */
export function announcesCache(setting: CacheAnnounce, notable: boolean): boolean {
  return setting === "always" || (setting === "changes" && notable);
}

export function registerBudget(api: ExtensionAPI, deps: BudgetDeps = {}): void {
  registerBudgetSettings(api);
  const readConfig = deps.readConfig ?? readBudgetConfig;
  const drift = new EstimatorDrift();
  const cache = new CacheHistory();

  let config: BudgetConfig = DEFAULT_BUDGET_CONFIG;
  let fingerprint: PrefixFingerprint | undefined;
  let pendingEstimate: number | undefined;
  let pendingCause: InvalidationId | undefined;
  let seenUsage = 0;
  let caching = true;
  let compactionAsked = false;

  const state: LiveState = {
    count: countTokens("", {}),
    sizes: { tools: 0, system: 0, messages: 0 },
    measuredPrefix: 0,
    plan: undefined,
    ledger: undefined,
    breakpoints: undefined,
    rewrites: [],
  };

  const snapshot = (): BudgetState => ({
    count: state.count,
    plan: state.plan,
    measuredPrefix: state.measuredPrefix,
    ledger: state.ledger,
    breakpoints: state.breakpoints,
    cache,
    drift,
    rewrites: state.rewrites,
    compactAtPressure: config.compactAtPressure,
  });

  const announce = (
    ctx: ExtensionContext,
    id: InvalidationId,
    inputUsd: number | undefined,
    qualifier?: string,
  ): void => {
    const receipt = priceInvalidation(id, state.sizes, inputUsd);
    const line = formatInvalidationReceipt(receipt, qualifier);
    state.rewrites.unshift(line);
    if (state.rewrites.length > MAX_INVALIDATION_LOG) state.rewrites.pop();
    if (config.announce) ctx.ui.notify(line, "warning");
  };

  /**
   * The cumulative budget's release valve. Compaction belongs to the host, so
   * this asks for it rather than rewriting history itself, and asks once per
   * fill so a window that stays full does not ask again on every turn.
   */
  const releaseValve = (ctx: ExtensionContext): void => {
    const ledger = state.ledger;
    if (ledger === undefined) return;
    if (ledger.pressure() < config.compactAtPressure) {
      compactionAsked = false;
      return;
    }
    if (compactionAsked) return;
    compactionAsked = true;
    const freed = ledger
      .releasePlan(config.compactAtPressure)
      .reduce((sum, item) => sum + item.worstCase, 0);
    const fill = `${(ledger.pressure() * 100).toFixed(0)}% full`;
    const compact = (ctx as { compact?: unknown }).compact;
    const canCompact = config.autoCompact && typeof compact === "function";
    ctx.ui.notify(
      canCompact
        ? `budget: conversation window ${fill} - compacting to release ${freed} tokens`
        : `budget: conversation window ${fill} - run /compact to release ${freed} tokens`,
      "warning",
    );
    if (canCompact) (compact as (options?: unknown) => void).call(ctx);
  };

  api.on("session_start", (_event, ctx) => {
    config = readConfig(ctx);
    fingerprint = undefined;
    state.plan = undefined;
    state.ledger = undefined;
    state.breakpoints = undefined;
    state.rewrites = [];
    drift.reset();
    cache.reset();
    seenUsage = 0;
    caching = true;
    compactionAsked = false;
    pendingCause = undefined;
  });

  api.on("context", (event, ctx) => {
    const model = modelOf(ctx);
    const systemPrompt = systemPromptOf(ctx);
    const tools = adaptTools(allToolsOf(api));

    const toolText = tools
      .map((tool) => `${tool.name}\n${tool.description}\n${tool.parametersJson}`)
      .join("\n");
    const rawMessages = (event.messages as readonly unknown[]).map((entry) =>
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {},
    );
    const messages = rawMessages.map((entry) => messageText(entry["content"]));

    // The chain, once per request. A provider count never exists preflight, so
    // this resolves to the model's tokenizer, or to the conservative walk when
    // the model matches no calibrated family — and the board says which.
    state.count = countTokens(systemPrompt, {
      model: model.id,
      families: config.families,
      correction: drift.correction(state.count.family),
    });
    const family = state.count.family;

    state.sizes = {
      tools: estimateTokens(toolText, family),
      system: estimateTokens(systemPrompt, family),
      messages: messages.reduce((sum, text) => sum + estimateTokens(text, family), 0),
    };
    // Counted over the joined prefix rather than summed per source: the two
    // paths only agree if attribution missed nothing.
    state.measuredPrefix = estimateTokens(`${toolText}\n${systemPrompt}`, family);

    const shape: RequestShape = {
      oauthIdentity: model.oauth,
      hasTools: tools.length > 0,
      toolsCacheable: model.toolsCacheable,
      hasMessages: messages.length > 0,
      caching,
    };
    state.breakpoints = planBreakpoints(shape, config.cacheBreakpoints);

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
      if (cause !== undefined) {
        pendingCause = cause;
        announce(ctx, cause, model.inputUsd);
      }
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
          kind: messageKind(rawMessages[index] ?? {}),
          worstCase: worstCaseTokens(estimate, family),
        });
      });
      releaseValve(ctx);
    }

    pendingEstimate = state.sizes.tools + state.sizes.system + state.sizes.messages;
    return undefined;
  });

  api.on("turn_end", (_event, ctx) => {
    const estimated = pendingEstimate;
    const cause = pendingCause;
    pendingEstimate = undefined;
    pendingCause = undefined;
    if (estimated === undefined) return;

    const entries = ctx.sessionManager.getEntries();
    let reported: number | undefined;
    let read = 0;
    let write = 0;
    let uncachedInput = 0;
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
      const plain = typeof input === "number" ? input : 0;
      const hit = typeof cacheRead === "number" ? cacheRead : 0;
      const written = typeof cacheWrite === "number" ? cacheWrite : 0;
      if (plain + hit + written > 0) {
        reported = plain + hit + written;
        read = hit;
        write = written;
        uncachedInput = plain;
      }
    }
    const hadEntry = seenUsage > 0;
    seenUsage = count;
    if (reported === undefined) return;

    drift.record({ family: state.count.family, estimated, reported });
    const verdict = classifyCache({ read, write, uncachedInput, cause, hadEntry });
    cache.record(verdict);
    // A turn that cached nothing is the observation that this model does not
    // cache; the breakpoint plan then stops claiming markers it never places.
    if (verdict.state === "uncached") caching = false;
    if (announcesCache(config.announceCache, isNotable(verdict.state))) {
      ctx.ui.notify(formatCacheVerdict(verdict), isNotable(verdict.state) ? "warning" : "info");
    }
  });

  api.on("session_compact", (event, ctx) => {
    compactionAsked = false;
    // Reprice the conversation segment to the post-compaction context, so the
    // receipt states what the next request actually re-pays.
    const after = contextEstimate(ctx, state.count.family);
    if (after !== undefined) state.sizes = { ...state.sizes, messages: after };
    // The fingerprint diff cannot see a message rewrite, so name the cause
    // here — otherwise the next turn's cache write reads as an aged-out entry.
    pendingCause = "compaction";
    const reason: unknown = (event as { reason?: unknown }).reason;
    announce(
      ctx,
      "compaction",
      modelOf(ctx).inputUsd,
      typeof reason === "string" ? reason : undefined,
    );
  });

  api.registerCommand("budget", {
    description: "prefix budget, cumulative conversation window, and prompt-cache state",
    handler: async (_args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const live = snapshot();
      if (ctx.mode !== "tui" || !ctx.hasUI || typeof ctx.ui.runBoard !== "function") {
        ctx.ui.notify(reportText(live), "info");
        return;
      }
      // The frame draws the legend on its bottom rule, but only the board's
      // binding table knows which keys it accepts, so the surface's generated
      // legend is handed up through this ref instead of restated here.
      let boardLegend: BudgetBoard["legend"] | undefined;
      await ctx.ui.runBoard({
        factory: (_tui, theme, _keybindings, done): Component => {
          const board = buildBudgetBoard(
            live,
            (color, text): string => theme.fg(color, text),
            (): void => done(undefined),
            BOARD_ROWS,
          );
          boardLegend = board.legend;
          return board.component;
        },
        frame: {
          title: "budget",
          legend: (width: number): string[] => boardLegend?.(width) ?? [],
          cancelValue: (): undefined => undefined,
        },
        dialog: async (): Promise<undefined> => undefined,
        headless: (): undefined => undefined,
      });
    },
  });
}

export default function (api: ExtensionAPI): void {
  registerBudget(api);
}

/**
 * sypi-statusline/statusline-state — one refresh's worth of HUD state: fold the
 * transcript once, read the probes, and shape the result into a HudState. Also
 * the state-side public face: the entry readers, git probes, profile settings
 * and tool signals it composes are re-exported here, so callers keep importing
 * one module.
 */
import { homedir } from "node:os";
import { sep } from "node:path";
import {
  usageSurfaceFromSnapshot,
  type ExtensionContext,
  type UsageSurface,
} from "../../../extension-api.ts";
import { cacheHitPercent, createSessionFold } from "../../session-usage.ts";
import { gitDiffStat, gitStatus, type StatuslineCommandRunner } from "./git-probe.ts";
import { ICONS, type HudState, type HudTempo } from "./hud-types.ts";
import type { StatuslineSettings } from "./statusline-settings.ts";
import { footerReadings, resolveThresholds, type UsageProvider } from "./usage.ts";

export {
  readSubagentActive,
  readSubagentTps,
  readSubagentUsage,
  readThinkingLevel,
} from "./session-entries.ts";
export {
  clearDiffCache,
  clearGitStatusCache,
  gitDiffStat,
  gitStatus,
  parseShortstat,
  type StatuslineCommandRunner,
} from "./git-probe.ts";
export {
  defaultStatuslineSettings,
  readStatuslineSettings,
  resetStatuslineSettingsWarnings,
  type StatuslineSettings,
} from "./statusline-settings.ts";
export {
  extractFollow,
  extractHosts,
  toolLabel,
  WORKING_FRAME_TOKENS,
  WORKING_MAX_COLUMNS,
} from "./tool-signals.ts";

export const PROVIDERS: UsageProvider[] = [
  { id: "anthropic", label: "Claude", icon: ICONS.claude },
  { id: "openai", label: "OpenAI", icon: ICONS.openai },
  { id: "xai", label: "Grok", icon: ICONS.grok },
];

function tildify(cwd: string): string {
  const home = homedir();
  if (cwd === home) return "~";
  return cwd.startsWith(home + sep) ? `~${cwd.slice(home.length)}` : cwd;
}

interface LiveInputs {
  now: number;
  effort?: string;
  liveTps?: number;
  tempo?: HudTempo;
  /** Resolved segment toggles + thresholds for the active profile. */
  settings: StatuslineSettings;
  /** Last-turn latency, ms — set at turn_end, undefined before the first turn. */
  lastTurnMs?: number;
  /**
   * Skip the expensive probes (git spawns + provider-usage read) for the first
   * cheap paint — they fill in on the deferred follow-up refresh.
   */
  deferExpensive?: boolean;
}

/** Memoized single-pass transcript fold — reused across back-to-back refreshes. */
let sessionFold: ReturnType<typeof createSessionFold> | undefined;

/**
 * The HUD slice the ledger drives, shared by the first build and the deferred
 * fill so both paths carry identical thresholds and freshness. An explicit
 * `statusline.thresholds.usage` wins; otherwise the ledger's own config owns
 * the levels, so the footer and the board never grade the same number twice.
 */
export function usageFields(
  surface: UsageSurface,
  settings: StatuslineSettings,
): Partial<HudState> {
  return {
    usage: footerReadings(surface),
    usageThresholds: resolveThresholds(
      surface.thresholds,
      settings.usageThresholdsSet ? settings.usageThresholds : undefined,
    ),
    usageFreshnessMs: surface.freshnessMs,
    ...(settings.usageLimit ? { usageLimit: true } : {}),
  };
}

type UsageModelRegistry = Pick<
  ExtensionContext["modelRegistry"],
  "getAvailable" | "getProviderAuthStatus"
>;

/**
 * A stored reading is not proof that its provider is usable now. Keep usage
 * windows only for providers with configured auth or an available model, and
 * never invent an empty daily/weekly reading for providers that are absent.
 */
export function configuredUsageSurface(
  surface: UsageSurface,
  registry: UsageModelRegistry,
): UsageSurface {
  if (surface.rows.length === 0) return surface;
  const available = new Set(registry.getAvailable().map((model) => model.provider));
  return {
    ...surface,
    rows: surface.rows.filter(
      (row) => available.has(row.id) || registry.getProviderAuthStatus(row.id).configured,
    ),
  };
}

export async function buildState(
  pi: StatuslineCommandRunner,
  ctx: ExtensionContext,
  live: LiveInputs,
): Promise<HudState> {
  // The runtime's pre-selection placeholder model (interactive-mode's
  // isUnknownModel) would paint "unknown off"; hint at /model instead.
  const noModel =
    ctx.model !== undefined &&
    ctx.model.provider === "unknown" &&
    ctx.model.id === "unknown" &&
    ctx.model.api === "unknown";
  const modelName = noModel
    ? "no model | /model"
    : typeof ctx.model?.name === "string"
      ? ctx.model.name
      : "model";
  const defer = live.deferExpensive === true;

  const surface = defer
    ? undefined
    : configuredUsageSurface(
        usageSurfaceFromSnapshot(await ctx.ui.readUsageSnapshot()),
        ctx.modelRegistry,
      );

  const git = defer ? {} : await gitStatus(pi, ctx.cwd, live.now);
  const diff = defer ? undefined : await gitDiffStat(pi, ctx.cwd, live.now);
  const entries = ctx.sessionManager.getEntries();
  const isOAuth = (provider: string, modelId: string): boolean => {
    const model = ctx.modelRegistry.find(provider, modelId);
    return model !== undefined && ctx.modelRegistry.isUsingOAuth(model);
  };
  // ONE pass over the transcript instead of 7: totals, cost, goal, agent,
  // subagent tok/s, and the bypass + ultracode toggles.
  const fold = (sessionFold ??= createSessionFold()).read(entries, live.now, isOAuth);
  const totals = fold.totals;
  const costUsd = fold.cost;
  const goal = fold.activeGoal;
  const activeAgent = fold.activeAgent;
  const subagentTps = fold.subagentTps;
  const contextUsage = ctx.getContextUsage();
  const contextPercent =
    contextUsage !== undefined && contextUsage.percent !== null ? contextUsage.percent : undefined;
  const contextWindow =
    contextUsage !== undefined && contextUsage.contextWindow > 0
      ? contextUsage.contextWindow
      : undefined;
  const modelIcon = PROVIDERS.find((p) => p.id === ctx.model?.provider)?.icon;
  // Cache-hit rate = cached reads / all input-side tokens (uncached
  // input + cache reads + cache writes) — the shared core helper.
  const cacheHitPct = cacheHitPercent(totals);
  const headerTimestamp = ctx.sessionManager.getHeader()?.timestamp;
  const sessionStartMs = headerTimestamp !== undefined ? Date.parse(headerTimestamp) : Number.NaN;

  return {
    modelName,
    profile: ctx.activeProfileName ?? "trusted",
    dir: tildify(ctx.cwd),
    usage: [],
    ...(surface !== undefined ? usageFields(surface, live.settings) : {}),
    // an effort level beside "no model" would read as a live setting
    ...(live.effort !== undefined && !noModel ? { effort: live.effort } : {}),
    ...(live.liveTps !== undefined ? { tps: live.liveTps } : {}),
    ...(subagentTps !== undefined ? { subagentTps } : {}),
    ...(contextPercent !== undefined ? { contextPercent } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(modelIcon !== undefined && modelIcon !== "" ? { modelIcon } : {}),
    // HUD ↑/↓ are CUMULATIVE SESSION TOTALS, not this-turn deltas: ↑ = session
    // input INCLUDING cached reads (cached-input tokens were still consumed as
    // input — only cacheWrite is billed separately), ↓ = session output.
    // See the HUD legend in this extension's README. Math intentionally unchanged.
    ...(totals !== undefined
      ? { tokensUp: totals.input + totals.cacheRead, tokensDown: totals.output }
      : {}),
    ...(cacheHitPct !== undefined ? { cacheHitPercent: cacheHitPct } : {}),
    ...(live.tempo !== undefined ? { tempo: live.tempo } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(git.branch !== undefined ? { branch: git.branch } : {}),
    ...(git.unpushed !== undefined ? { unpushed: git.unpushed } : {}),
    ...(diff !== undefined ? { diff } : {}),
    ...(Number.isNaN(sessionStartMs) ? {} : { sessionStartMs }),
    ...(fold.bypass ? { bypass: true } : {}),
    ...(fold.ultracode ? { ultracode: true } : {}),
    ...(goal !== undefined ? { goal } : {}),
    ...(activeAgent !== undefined ? { activeAgent } : {}),
    // segments (profile-gated). follow + egress are injected live at render
    // time (they change on tool events between refreshes); these are the fields
    // that only change on a refresh boundary.
    ...(live.settings.latency && live.lastTurnMs !== undefined
      ? { lastTurnMs: live.lastTurnMs }
      : {}),
    ...(live.settings.contextMeter
      ? { contextMeter: true, contextThresholds: live.settings.contextThresholds }
      : {}),
    // profile-ordered segment layout; absent keeps the built-in order
    ...(live.settings.order.length > 0 ? { order: live.settings.order } : {}),
  };
}

import { homedir } from "node:os";
import { basename, sep } from "node:path";
import {
  activityMessage,
  toolActivity,
  usageSurfaceFromSnapshot,
  type ExtensionAPI,
  type ExtensionContext,
  type ThemeColor,
  type UsageSurface,
} from "../../../extension-api.ts";
import { cacheHitPercent, createSessionFold } from "../../session-usage.ts";
import {
  DEFAULT_CONTEXT_THRESHOLDS,
  ICONS,
  STATUSLINE_SEGMENT_IDS,
  type DiffStat,
  type HudState,
  type HudTempo,
} from "./hud-render.ts";
import {
  DEFAULT_USAGE_THRESHOLDS,
  footerReadings,
  resolveThresholds,
  type Thresholds,
  type UsageProvider,
} from "./usage.ts";

export const PROVIDERS: UsageProvider[] = [
  { id: "anthropic", label: "Claude", icon: ICONS.claude },
  { id: "openai", label: "OpenAI", icon: ICONS.openai },
  { id: "xai", label: "Grok", icon: ICONS.grok },
];

/** Minimal command execution surface used by the package-owned HUD probes. */
export type StatuslineCommandRunner = Pick<ExtensionAPI, "exec">;

// ── live state collection ───────────────────────────────────────────────────

function tildify(cwd: string): string {
  const home = homedir();
  if (cwd === home) return "~";
  return cwd.startsWith(home + sep) ? `~${cwd.slice(home.length)}` : cwd;
}

/** Latest `custom` entry data for a customType, or undefined. */
function latestCustomData(
  entries: readonly unknown[],
  customType: string,
): Record<string, unknown> | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "custom" || record["customType"] !== customType) continue;
    const data = record["data"];
    return typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : undefined;
  }
  return undefined;
}

/** /fuckit bypass state (`sypi.fuckit` contract: `{ bypass }`). */
export function readFuckit(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "sypi.fuckit")?.["bypass"] === true;
}

/** Ultracode mode (`sypi.ultracode` contract: `{ on }`). */
export function readUltracode(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "sypi.ultracode")?.["on"] === true;
}

/** The agent the session is acting as (`sypi.subagents.active`);
 *  undefined when unset — the HUD then shows no active-agent span. */
export function readActiveAgent(entries: readonly unknown[]): string | undefined {
  const name = latestCustomData(entries, "sypi.subagents.active")?.["name"];
  return typeof name === "string" && name !== "" ? name : undefined;
}

/** A heartbeat older than this (by its `at` stamp) is stale: the producer
 *  stopped beating, so its agents are no longer live. */
export const SUBAGENT_STALE_MS = 30_000;
/** Seconds the heartbeat's `tokensLast10s` counts over, mirroring the
 *  producer's contract (core/subagents/usage.ts). */
const SUBAGENT_TPS_WINDOW_SECONDS = 10;

/** An absent/non-numeric `at` is unknown, not stale — never dropped. */
function heartbeatStale(data: Record<string, unknown>, now: number): boolean {
  const at = data["at"];
  return typeof at === "number" && now - at > SUBAGENT_STALE_MS;
}

/** Subagent tokens/sec from the latest usage heartbeat. Undefined when
 *  zero, missing, stale, or the latest entry is a completion record. */
export function readSubagentTps(entries: readonly unknown[], now: number): number | undefined {
  const data = latestCustomData(entries, "sypi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return undefined;
  const tokens = data["tokensLast10s"];
  if (typeof tokens !== "number" || tokens <= 0) return undefined;
  const active = data["active"];
  if (typeof active === "number" && active <= 0) return undefined;
  return tokens / SUBAGENT_TPS_WINDOW_SECONDS;
}

/** Live subagent count from the latest (non-stale) usage heartbeat, or undefined when none. */
export function readSubagentActive(entries: readonly unknown[], now: number): number | undefined {
  const data = latestCustomData(entries, "sypi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return undefined;
  const active = data["active"];
  return typeof active === "number" && active > 0 ? active : undefined;
}

/** tok/s AND live count from a single scan of the latest heartbeat — the 1s
 *  tick needs both. Semantics match {@link readSubagentTps} + {@link readSubagentActive}. */
export function readSubagentUsage(
  entries: readonly unknown[],
  now: number,
): { tps?: number; active?: number } {
  const data = latestCustomData(entries, "sypi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return {};
  const activeRaw = data["active"];
  const active = typeof activeRaw === "number" && activeRaw > 0 ? activeRaw : undefined;
  const tokens = data["tokensLast10s"];
  const live = typeof activeRaw === "number" && activeRaw <= 0;
  const tps =
    typeof tokens === "number" && tokens > 0 && !live
      ? tokens / SUBAGENT_TPS_WINDOW_SECONDS
      : undefined;
  return { ...(tps !== undefined ? { tps } : {}), ...(active !== undefined ? { active } : {}) };
}

/** Restore the current effort from the latest `thinking_level_change` entry. */
export function readThinkingLevel(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "thinking_level_change") continue;
    const level = record["thinkingLevel"];
    return typeof level === "string" ? level : undefined;
  }
  return undefined;
}

interface GitStatus {
  branch?: string;
  unpushed?: number;
}

const GIT_STATUS_TTL_MS = 5_000;
let statusCache: { fetchedAt: number; cwd: string; status: GitStatus } | undefined;
// Coalesces overlapping callers onto the one fetch in flight for `cwd`, so a
// second probe that lands while the first hasn't resolved yet awaits the same
// result instead of spawning a duplicate git child; whichever were-two writes
// becomes one, so there's no last-completer-wins race on statusCache either.
let statusInFlight: { cwd: string; promise: Promise<GitStatus> } | undefined;

/** Drop the cached git status (tests). */
export function clearGitStatusCache(): void {
  statusCache = undefined;
  statusInFlight = undefined;
}

/** Branch + unpushed count, cached with the same 5s TTL as {@link gitDiffStat}. */
export async function gitStatus(
  pi: StatuslineCommandRunner,
  cwd: string,
  now: number,
): Promise<GitStatus> {
  const cached = statusCache;
  if (cached !== undefined && cached.cwd === cwd && now - cached.fetchedAt < GIT_STATUS_TTL_MS) {
    return cached.status;
  }
  const pending = statusInFlight;
  if (pending !== undefined && pending.cwd === cwd) return pending.promise;
  const promise = (async (): Promise<GitStatus> => {
    let status: GitStatus;
    try {
      const branchResult = await pi.exec("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
        timeout: 2000,
      });
      if (branchResult.code !== 0) {
        status = {};
      } else {
        const branch = branchResult.stdout.trim();
        const countResult = await pi.exec("git", ["-C", cwd, "rev-list", "--count", "@{u}..HEAD"], {
          timeout: 2000,
        });
        const unpushed =
          countResult.code === 0 ? Number.parseInt(countResult.stdout.trim(), 10) : Number.NaN;
        status = Number.isNaN(unpushed) ? { branch } : { branch, unpushed };
      }
    } catch {
      status = {};
    }
    statusCache = { fetchedAt: now, cwd, status };
    return status;
  })();
  statusInFlight = { cwd, promise };
  try {
    return await promise;
  } finally {
    if (statusInFlight?.promise === promise) statusInFlight = undefined;
  }
}

/** Parse `git diff --shortstat` output. Undefined when there are no changes. */
export function parseShortstat(out: string): DiffStat | undefined {
  const files = /(\d+) files? changed/.exec(out);
  if (files === null) return undefined;
  const insertions = /(\d+) insertions?\(\+\)/.exec(out);
  const deletions = /(\d+) deletions?\(-\)/.exec(out);
  return {
    files: Number.parseInt(files[1] ?? "0", 10),
    insertions: insertions !== null ? Number.parseInt(insertions[1] ?? "0", 10) : 0,
    deletions: deletions !== null ? Number.parseInt(deletions[1] ?? "0", 10) : 0,
  };
}

const DIFF_TTL_MS = 5_000;
let diffCache: { fetchedAt: number; cwd: string; diff: DiffStat | undefined } | undefined;
// Same in-flight coalescing as statusInFlight above, for the diff probe's git child.
let diffInFlight: { cwd: string; promise: Promise<DiffStat | undefined> } | undefined;

/** Drop the cached diff (tests). */
export function clearDiffCache(): void {
  diffCache = undefined;
  diffInFlight = undefined;
}

export async function gitDiffStat(
  pi: StatuslineCommandRunner,
  cwd: string,
  now: number,
): Promise<DiffStat | undefined> {
  const cached = diffCache;
  if (cached !== undefined && cached.cwd === cwd && now - cached.fetchedAt < DIFF_TTL_MS) {
    return cached.diff;
  }
  const pending = diffInFlight;
  if (pending !== undefined && pending.cwd === cwd) return pending.promise;
  const promise = (async (): Promise<DiffStat | undefined> => {
    let diff: DiffStat | undefined;
    try {
      const result = await pi.exec("git", ["-C", cwd, "diff", "--shortstat", "HEAD"], {
        timeout: 2000,
      });
      diff = result.code === 0 ? parseShortstat(result.stdout) : undefined;
    } catch {
      diff = undefined;
    }
    diffCache = { fetchedAt: now, cwd, diff };
    return diff;
  })();
  diffInFlight = { cwd, promise };
  try {
    return await promise;
  } finally {
    if (diffInFlight?.promise === promise) diffInFlight = undefined;
  }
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
    ? "no model · /model"
    : typeof ctx.model?.name === "string"
      ? ctx.model.name
      : "model";
  const defer = live.deferExpensive === true;

  const surface = defer ? undefined : usageSurfaceFromSnapshot(await ctx.ui.readUsageSnapshot());

  const git = defer ? {} : await gitStatus(pi, ctx.cwd, live.now);
  const diff = defer ? undefined : await gitDiffStat(pi, ctx.cwd, live.now);
  const entries = ctx.sessionManager.getEntries();
  const isOAuth = (provider: string, modelId: string): boolean => {
    const model = ctx.modelRegistry.find(provider, modelId);
    return model !== undefined && ctx.modelRegistry.isUsingOAuth(model);
  };
  // ONE pass over the transcript instead of 7: totals, cost, goal, agent,
  // subagent tok/s, and the /fuckit + ultracode toggles.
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
    profile: ctx.activeProfileName ?? "personal",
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
    ...(fold.fuckit ? { bypass: true } : {}),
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

// ── working indicator ───────────────────────────────────────────────

/** Amber pulse for `ctx.ui.setWorkingIndicator`: one NF glyph stepped through
 *  theme tokens (frames are rendered verbatim, so we add our own colors). */
export const WORKING_FRAME_TOKENS: readonly ThemeColor[] = [
  "dim",
  "muted",
  "warning",
  "accent",
  "warning",
  "muted",
];

/** Columns the working message may spend before it starts dropping cells. */
const WORKING_MAX_COLUMNS = 48;

/**
 * Working-indicator label for a running tool: `reading manager.ts`. The verb is
 * the one the tool declared for itself, so a tool that declared nothing gets no
 * invented phrasing — it falls through to the plain indicator instead. The
 * subject is reduced to a basename or a program name, which is also what keeps
 * an inline secret out of a footer that stays on screen.
 */
export function toolLabel(toolName: string, args: unknown): string | undefined {
  const phrase = toolActivity.phrase(toolName, args);
  return phrase === undefined ? undefined : activityMessage(phrase, WORKING_MAX_COLUMNS);
}

// ── enhancement segments (config + data collection) ────────────────────

/** Resolved statusline segment toggles + thresholds for the active profile. */
export interface StatuslineSettings {
  /** Show the tempo ledger line (TTFT + gated gen-speed). */
  tempo: boolean;
  /** Show the last-turn latency segment. */
  latency: boolean;
  /** Show the always-visible usage-limit peak pill. */
  usageLimit: boolean;
  /** Render the context cell as a fill meter (bar) rather than bare `ctx N%`. */
  contextMeter: boolean;
  /** Show the file:line the agent is currently touching. */
  follow: boolean;
  /** Show the egress ledger (distinct hosts touched this session). */
  egress: boolean;
  /** Warn/critical thresholds for the usage segments. */
  usageThresholds: Thresholds;
  /** The profile stated `thresholds.usage`; otherwise the ledger's config owns
   *  the levels and this default is never applied. */
  usageThresholdsSet: boolean;
  /** Warn/critical thresholds for the context meter. */
  contextThresholds: Thresholds;
  /** Segment ids in display order (whitelist); empty = built-in order. */
  order: readonly string[];
}

/** All segments off, thresholds at their defaults — the pre-config baseline. */
export function defaultStatuslineSettings(): StatuslineSettings {
  return {
    tempo: false,
    latency: false,
    usageLimit: false,
    contextMeter: false,
    follow: false,
    egress: false,
    usageThresholds: DEFAULT_USAGE_THRESHOLDS,
    usageThresholdsSet: false,
    contextThresholds: DEFAULT_CONTEXT_THRESHOLDS,
    order: [],
  };
}

/** Read a `{ warn, critical }` pair defensively, falling back per-field. */
function readThresholds(raw: unknown, fallback: Thresholds): Thresholds {
  if (typeof raw !== "object" || raw === null) return fallback;
  const rec = raw as Record<string, unknown>;
  return {
    warn: typeof rec["warn"] === "number" ? rec["warn"] : fallback.warn,
    critical: typeof rec["critical"] === "number" ? rec["critical"] : fallback.critical,
  };
}

/** Accept only a real boolean; anything else is a mistype → default + warn. */
const asBool = (raw: unknown): boolean | undefined => (typeof raw === "boolean" ? raw : undefined);

/** Accept only an object for the `thresholds` sub-block (fields read per-field). */
const asRecord = (raw: unknown): Record<string, unknown> | undefined =>
  typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : undefined;

const warnedSettings = new Set<string>();

/** Drop one-shot setting warnings between isolated test sessions. */
export function resetStatuslineSettingsWarnings(): void {
  warnedSettings.clear();
}

function describeSetting(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function statuslineConfig(
  block: unknown,
  onBadKey: ((message: string) => void) | undefined,
): {
  tempo: boolean;
  latency: boolean;
  usageLimit: boolean;
  contextMeter: boolean;
  follow: boolean;
  egress: boolean;
  order: string[];
  thresholds: Record<string, unknown>;
} {
  const record =
    typeof block === "object" && block !== null ? (block as Record<string, unknown>) : undefined;
  const invalid = (key: string, raw: unknown): void => {
    if (!warnedSettings.has(key)) {
      warnedSettings.add(key);
      onBadKey?.(
        `profile setting "statusline.${key}" is invalid (got ${describeSetting(raw)}) — using the default`,
      );
    }
  };
  const boolean = (key: string): boolean => {
    const raw = record?.[key];
    if (raw === undefined) return false;
    const accepted = asBool(raw);
    if (accepted !== undefined) return accepted;
    invalid(key, raw);
    return false;
  };
  const rawThresholds = record?.["thresholds"];
  const thresholds = rawThresholds === undefined ? {} : asRecord(rawThresholds);
  if (rawThresholds !== undefined && thresholds === undefined) invalid("thresholds", rawThresholds);
  const rawOrder = record?.["order"];
  const order: string[] = [];
  if (rawOrder !== undefined) {
    if (!Array.isArray(rawOrder)) {
      invalid("order", rawOrder);
    } else {
      const seen = new Set<string>();
      for (const entry of rawOrder) {
        if (typeof entry !== "string" || !STATUSLINE_SEGMENT_IDS.includes(entry)) {
          invalid("order", entry);
          continue;
        }
        if (seen.has(entry)) continue;
        seen.add(entry);
        order.push(entry);
      }
    }
  }
  return {
    tempo: boolean("tempo"),
    latency: boolean("latency"),
    usageLimit: boolean("usageLimit"),
    contextMeter: boolean("contextMeter"),
    follow: boolean("follow"),
    egress: boolean("egress"),
    order,
    thresholds: thresholds ?? {},
  };
}

/** Resolve the segment toggles + thresholds via the shared per-key defensive
 *  read: a bad value in one key falls back to its default, never the siblings. */
export function readStatuslineSettings(
  statusline: unknown,
  options?: { onBadKey?: (message: string) => void },
): StatuslineSettings {
  const parsed = statuslineConfig(statusline, options?.onBadKey);
  const { thresholds, ...toggles } = parsed;
  return {
    ...toggles,
    usageThresholds: readThresholds(thresholds["usage"], DEFAULT_USAGE_THRESHOLDS),
    usageThresholdsSet: thresholds["usage"] !== undefined,
    contextThresholds: readThresholds(thresholds["context"], DEFAULT_CONTEXT_THRESHOLDS),
  };
}

/** URLs anywhere in a text arg — capture the authority (scheme-stripped) only. */
const URL_IN_TEXT = /\bhttps?:\/\/([^\s/"'`|<>]+)/gi;

/** Hostname from a URL authority: drop any `user:pass@` and `:port`, lowercased. */
function hostFromAuthority(authority: string): string | undefined {
  const afterAt = authority.includes("@")
    ? authority.slice(authority.lastIndexOf("@") + 1)
    : authority;
  const host = afterAt.split(":")[0]?.trim().toLowerCase();
  return host !== undefined && host !== "" ? host : undefined;
}

/** Distinct egress hosts from a tool call's `url`/`command`/`cmd`. Only the
 *  host is surfaced — never path, query, or userinfo. */
export function extractHosts(args: unknown): string[] {
  const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const hosts = new Set<string>();
  const scan = (text: string): void => {
    for (const match of text.matchAll(URL_IN_TEXT)) {
      const host = hostFromAuthority(match[1] ?? "");
      if (host !== undefined) hosts.add(host);
    }
  };
  const url = record["url"];
  if (typeof url === "string") {
    if (/^https?:\/\//i.test(url)) scan(url);
    else {
      // a fetch tool handed a bare `example.com/...` without a scheme
      const host = hostFromAuthority(url.split(/[/?#]/)[0] ?? "");
      if (host !== undefined && host.includes(".")) hosts.add(host);
    }
  }
  for (const key of ["command", "cmd"]) {
    const value = record[key];
    if (typeof value === "string") scan(value);
  }
  return [...hosts];
}

/** First positive line-ish number among common tool args (Read `offset`, edit start line). */
function firstLineNumber(record: Record<string, unknown>): number | undefined {
  for (const key of ["line", "start_line", "startLine", "lineNumber", "offset"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  return undefined;
}

/** The `basename[:line]` a file-bearing tool call is touching (follow mode).
 *  Only the basename is surfaced, matching {@link toolLabel}'s secret-safety. */
export function extractFollow(args: unknown): string | undefined {
  const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const path = record["path"] ?? record["file_path"];
  if (typeof path !== "string" || path === "") return undefined;
  const name = basename(path);
  const line = firstLineNumber(record);
  return line !== undefined ? `${name}:${line}` : name;
}

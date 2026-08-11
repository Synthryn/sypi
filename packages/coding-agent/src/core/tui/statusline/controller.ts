import { performance } from "node:perf_hooks";
import {
  activityMessage,
  clampLines,
  openBoardCount,
  toolActivity,
  usageSurfaceFromSnapshot,
  type ExtensionContext,
} from "../../../extension-api.ts";
import { isPlanMode } from "../../plan-mode.ts";
import { createTpsTracker } from "../../session-usage.ts";
import type { StatuslineLiveHooks } from "../../statusline-live-hooks.ts";
import {
  ICONS,
  paint,
  renderHud,
  type FooterFactory,
  type HudState,
  type HudTempo,
} from "./hud-render.ts";
import {
  buildState,
  configuredUsageSurface,
  defaultStatuslineSettings,
  extractFollow,
  extractHosts,
  gitDiffStat,
  gitStatus,
  readStatuslineSettings,
  readSubagentActive,
  readSubagentTps,
  readSubagentUsage,
  readThinkingLevel,
  type StatuslineCommandRunner,
  toolLabel,
  usageFields,
  WORKING_FRAME_TOKENS,
  WORKING_MAX_COLUMNS,
  type StatuslineSettings,
} from "./statusline-state.ts";
import { modelTpsCap, TempoLedger, TPS_NONE } from "./tempo.ts";
import { loadTempoCache, saveTempoCache } from "./tempo-cache.ts";
import { createTpsHold } from "./tps-hold.ts";

export * from "./hud-render.ts";
export * from "./statusline-state.ts";
export * from "./statusline-order.ts";
export { loadTempoCache } from "./tempo-cache.ts";
export { createTpsHold, TPS_HOLD_MS, type TpsHold } from "./tps-hold.ts";
export {
  DEFAULT_USAGE_THRESHOLDS,
  thresholdColor,
  usagePeak,
  type Thresholds,
  type UsageReading,
  type UsageWindowCell,
} from "./usage.ts";

const REFRESH_INTERVAL_MS = 1_000;
const TPS_THROTTLE_MS = 250;
const WORKING_INTERVAL_MS = 140;
const WAITING_FOR_MODEL = "thinking · waiting for model";

/** Cumulative output-token count from a (possibly streaming) assistant message. */
function messageOutput(message: unknown): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const usage = (message as Record<string, unknown>)["usage"];
  if (typeof usage !== "object" || usage === null) return undefined;
  const output = (usage as Record<string, unknown>)["output"];
  return typeof output === "number" ? output : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Describe the observable phase of a streamed assistant message. */
function assistantWorkingPhase(message: unknown): string | undefined {
  if (!isRecord(message) || message["role"] !== "assistant") return undefined;
  const content = message["content"];
  if (!Array.isArray(content)) return undefined;

  let toolName: string | undefined;
  let hasThinking = false;
  let hasText = false;
  for (const block of content) {
    if (!isRecord(block)) continue;
    const type = block["type"];
    if (type === "toolCall") {
      const name = block["name"];
      if (typeof name === "string" && name.trim() !== "") toolName = name.trim();
    } else if (type === "thinking") {
      const thinking = block["thinking"];
      if (typeof thinking === "string" && thinking.trim() !== "") hasThinking = true;
    } else if (type === "text") {
      const text = block["text"];
      if (typeof text === "string" && text.trim() !== "") hasText = true;
    }
  }

  if (toolName !== undefined) {
    const detail = activityMessage(
      { verb: "preparing", subject: toolName },
      Math.max(1, WORKING_MAX_COLUMNS - 11),
    );
    return `thinking · ${detail}`;
  }
  if (hasThinking) return "thinking · receiving reasoning";
  if (hasText) return "thinking · receiving response";
  return undefined;
}

/** Create the package-owned HUD lifecycle handlers for one interactive session. */
export function createStatuslineLiveHooks(pi: StatuslineCommandRunner): StatuslineLiveHooks {
  let state: HudState | undefined;
  let requestRender: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let effort: string | undefined;
  let liveTps: number | undefined;
  let lastTpsAt = 0;
  const tpsTracker = createTpsTracker();
  // hold the last computed tok/s for TPS_HOLD_MS after streaming stops,
  // so the segment lingers instead of vanishing the instant the tracker idles.
  const tpsHold = createTpsHold();
  // the tempo ledger (TTFT + gated gen-speed), off unless the active
  // profile enables it. `learnedCaps` supplements the static per-model cap map
  // from stall-free non-tool turns, persisted to sypi/tempo-cache.json.
  const tempo = new TempoLedger();
  let tempoEnabled = false;
  const learnedCaps = new Map<string, number>();
  const capFor = (id: string): number | undefined => {
    const learned = learnedCaps.get(id);
    const stat = modelTpsCap(id);
    if (learned === undefined) return stat;
    return stat === undefined ? learned : Math.max(stat, learned);
  };
  const readTempo = (ctx: ExtensionContext): HudTempo | undefined => {
    if (!tempoEnabled) return undefined;
    const reading = tempo.tps(ctx.model?.id ?? "", capFor);
    if (reading.ttftMs === undefined && reading.tps === undefined) return undefined;
    return {
      tps: reading.tps ?? TPS_NONE,
      ...(reading.ttftMs !== undefined ? { ttftMs: reading.ttftMs } : {}),
    };
  };
  const learnFromTurn = (ctx: ExtensionContext): void => {
    if (!tempoEnabled) return;
    const modelId = ctx.model?.id ?? "";
    const reading = tempo.tps(modelId, capFor);
    if (!reading.learnable || reading.tps === undefined || modelId === "") return;
    if (reading.tps > (learnedCaps.get(modelId) ?? 0)) {
      learnedCaps.set(modelId, reading.tps);
      try {
        saveTempoCache(learnedCaps);
      } catch (error) {
        ctx.ui.notify(
          `statusline: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
      }
    }
  };
  // working indicator: the live ctx (for entries + ui between events),
  // the running tool's label, when work started, and the last message pushed.
  let liveCtx: ExtensionContext | undefined;
  let currentTool: string | undefined;
  let currentPhase: string | undefined;
  let workStartedAt: number | undefined;
  let lastWorking: string | undefined;
  let sessionGeneration = 0;
  // Bumped on every refresh() call so an older refresh's buildState() result
  // (resolving after a newer one) is dropped instead of clobbering it.
  let refreshGeneration = 0;
  // enhancement segments. `settings` is resolved from the active profile on
  // session_start; the rest are live trackers fed by turn/tool events. follow +
  // egress are read at render time (they change on tool events between refreshes).
  let settings: StatuslineSettings = defaultStatuslineSettings();
  let turnStartMs: number | undefined; // wall clock at turn_start (latency)
  let lastTurnMs: number | undefined; // last completed turn's latency
  let currentFollow: string | undefined; // basename[:line] the agent last touched
  const egressHosts = new Set<string>(); // distinct hosts touched this session
  let lastEgressHost: string | undefined; // first newly-seen host of the latest call (the one to flag)
  let lastEgressNew = false; // did the latest call introduce a new host?

  /** The activity tracker is process-scoped, so a session boundary must not
   *  let an interrupted call describe work in the next session. */
  const resetWorking = (ctx?: ExtensionContext): void => {
    currentTool = undefined;
    currentPhase = undefined;
    workStartedAt = undefined;
    toolActivity.clearLive();
    if (lastWorking !== undefined) {
      lastWorking = undefined;
      ctx?.ui.setWorkingMessage();
    }
  };

  /** Push the live working message: the running tool, else "N agents live",
   *  plus elapsed seconds; restores the host default when neither applies. */
  const updateWorking = (now: number, known?: { active: number | undefined }): void => {
    const ctx = liveCtx;
    if (ctx === undefined) return;
    // The card seam reports a call from its first streamed argument, which is
    // earlier than tool_execution_start; the event-driven label is the fallback
    // for a tool that renders through something other than the shared card.
    const intentOptions = { others: toolActivity.liveCount() - 1 };
    let label =
      toolActivity.current() === undefined
        ? currentTool
        : activityMessage(toolActivity.current(), WORKING_MAX_COLUMNS, undefined, intentOptions);
    if (label === undefined) {
      const active =
        known !== undefined
          ? known.active
          : readSubagentActive(ctx.sessionManager.getEntries(), now);
      if (active !== undefined) label = `${active} agent${active === 1 ? "" : "s"} live`;
    }
    if (label === undefined) label = currentPhase;
    if (label === undefined) {
      if (lastWorking !== undefined) {
        lastWorking = undefined;
        ctx.ui.setWorkingMessage();
      }
      return;
    }
    const message =
      workStartedAt !== undefined
        ? `${label} · ${Math.max(0, Math.floor((now - workStartedAt) / 1000))}s`
        : label;
    if (message !== lastWorking) {
      lastWorking = message;
      ctx.ui.setWorkingMessage(message);
    }
  };

  /** Write the (live-or-held) rate into `next` (deleting a decayed one) and mirror it in `liveTps`. */
  const applyTps = (next: HudState, now: number): void => {
    liveTps = tpsHold.value(tpsTracker.rate(now), now);
    if (liveTps === undefined) delete next.tps;
    else next.tps = liveTps;
  };

  /** Re-derive tps/subagentTps/tempo fresh from the shared trackers into `next`.
   *  Used by both the 1s tick and refresh()'s post-await commit, so a refresh
   *  that awaited buildState() can't regress a value a tick/messageUpdate already
   *  advanced while it was in flight — this always writes the current reading. */
  const applyLiveFields = (
    next: HudState,
    ctx: ExtensionContext | undefined,
    now: number,
  ): number | undefined => {
    applyTps(next, now);
    let subActive: number | undefined;
    if (ctx !== undefined) {
      const sub = readSubagentUsage(ctx.sessionManager.getEntries(), now);
      subActive = sub.active;
      if (sub.tps === undefined) delete next.subagentTps;
      else next.subagentTps = sub.tps;
      const tempoReading = readTempo(ctx);
      if (tempoReading === undefined) delete next.tempo;
      else next.tempo = tempoReading;
    }
    return subActive;
  };

  /** follow + egress overlay, read live at render time so they update the
   *  instant a tool event fires, not only on the next refresh boundary. */
  const liveSegments = (): Partial<HudState> => {
    const overlay: Partial<HudState> = {};
    if (settings.follow && currentFollow !== undefined) overlay.follow = currentFollow;
    if (settings.egress && egressHosts.size > 0) {
      overlay.egress = {
        count: egressHosts.size,
        ...(lastEgressNew && lastEgressHost !== undefined ? { newHost: lastEgressHost } : {}),
      };
    }
    // plan mode is session state read live, so a Shift+Tab toggle repaints
    // the segment without waiting for a refresh boundary.
    if (isPlanMode()) overlay.planMode = true;
    return overlay;
  };

  const footerFactory: FooterFactory = (tui, theme, footerData) => {
    requestRender = (): void => {
      tui.requestRender();
    };
    return {
      render(width: number): string[] {
        if (state === undefined) return [];
        // the subagents pill is live footer data (ctx.ui.setStatus), read per render
        const pill = footerData.getExtensionStatuses().get("subagents");
        const hud: HudState = {
          ...state,
          ...(pill !== undefined ? { agentsPill: pill } : {}),
          ...liveSegments(),
          // separator rule when a Convention-A board is open (core seam).
          ...(openBoardCount() > 0 ? { overlayOpen: true } : {}),
        };
        return clampLines(paint(renderHud(hud, Date.now(), width), theme), width);
      },
      invalidate(): void {},
    };
  };

  const refresh = async (ctx: ExtensionContext): Promise<void> => {
    const sessionAtStart = sessionGeneration;
    const generation = ++refreshGeneration;
    const now = Date.now();
    // Re-derive through the hold so a refresh (turn_end, model_select) carries
    // the held rate rather than dropping it.
    liveTps = tpsHold.value(tpsTracker.rate(now), now);
    const tempoReading = readTempo(ctx);
    const built = await buildState(pi, ctx, {
      now,
      settings,
      ...(effort !== undefined ? { effort } : {}),
      ...(liveTps !== undefined ? { liveTps } : {}),
      ...(tempoReading !== undefined ? { tempo: tempoReading } : {}),
      ...(lastTurnMs !== undefined ? { lastTurnMs } : {}),
    });
    // A newer refresh, or a session boundary, superseded this call while
    // buildState() awaited — drop the stale result instead of clobbering it.
    if (generation !== refreshGeneration || sessionAtStart !== sessionGeneration) return;
    // tick()/messageUpdate() may have advanced tps/subagentTps/tempo during the
    // await; re-derive them now so this commit can't regress a fresher write.
    applyLiveFields(built, ctx, Date.now());
    state = built;
    requestRender?.();
  };

  /** Deferred fill of the expensive probes after the cheap first paint. Merges
   *  onto the current `state` — a full refresh would race message_update. */
  const deferredFill = async (generation: number): Promise<void> => {
    const ctx = liveCtx;
    if (ctx === undefined || generation !== sessionGeneration) return;
    // Its git/usage reads are cached for the probe TTL, so a newer refresh that
    // lands first would be rolled back by seconds-old values without this.
    const refreshAtStart = refreshGeneration;
    const now = Date.now();
    const git = await gitStatus(pi, ctx.cwd, now);
    const diff = await gitDiffStat(pi, ctx.cwd, now);
    const surface = configuredUsageSurface(
      usageSurfaceFromSnapshot(await ctx.ui.readUsageSnapshot()),
      ctx.modelRegistry,
    );
    if (state === undefined || generation !== sessionGeneration) return;
    if (refreshAtStart !== refreshGeneration) return;
    state = {
      ...state,
      ...usageFields(surface, settings),
      ...(git.branch !== undefined ? { branch: git.branch } : {}),
      ...(git.unpushed !== undefined ? { unpushed: git.unpushed } : {}),
      ...(diff !== undefined ? { diff } : {}),
    };
    requestRender?.();
  };

  // Lightweight tick: decay a stale tok/s, re-derive the subagent + tempo
  // rates (so they move/decay between message_update bursts too), and advance
  // the clock / reset countdowns via a fresh render. Never touches git/usage.
  const tick = (): void => {
    const now = Date.now();
    const ctx = liveCtx;
    // ONE scan for the latest subagent heartbeat, reused for both the tok/s
    // segment and the "N agents live" working message.
    let subActive: number | undefined;
    if (state !== undefined) {
      const next: HudState = { ...state };
      subActive = applyLiveFields(next, ctx, now);
      state = next;
    }
    // reuse the scan above (only meaningful when a ctx was present to scan)
    updateWorking(now, ctx !== undefined ? { active: subActive } : undefined);
    requestRender?.();
  };

  const stopTimer = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const sessionStart = async (_event: unknown, ctx: ExtensionContext): Promise<void> => {
    if (ctx.mode !== "tui") {
      resetWorking();
      sessionGeneration += 1;
      liveCtx = undefined;
      return;
    }
    resetWorking(ctx);
    const generation = (sessionGeneration += 1);
    // the tempo ledger and the enhancement-pack segments are opt-in
    // via the profile's `statusline` block (no new slash command). A mistyped
    // key falls to its default and warns once, per-key (never zeroing the block).
    const profileStatusline = ctx.readScopedSettings("statusline");
    settings = readStatuslineSettings(profileStatusline, {
      onBadKey: (message) => ctx.ui.notify(`sypi-statusline: ${message}`, "warning"),
    });
    tempoEnabled = settings.tempo;
    if (tempoEnabled && learnedCaps.size === 0) {
      try {
        for (const [id, cap] of loadTempoCache()) learnedCaps.set(id, cap);
      } catch (error) {
        ctx.ui.notify(
          `statusline: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
      }
    }
    liveCtx = ctx;
    // amber pulse — frames carry ANSI from the (just-applied) theme's
    // tokens; a later theme switch keeps these colors until the next session.
    ctx.ui.setWorkingIndicator({
      frames: WORKING_FRAME_TOKENS.map((token) => ctx.ui.theme.fg(token, ICONS.working)),
      intervalMs: WORKING_INTERVAL_MS,
    });
    effort = readThinkingLevel(ctx.sessionManager.getEntries()) ?? effort;
    ctx.ui.setFooter(footerFactory);
    // First paint from CHEAP state only: defer the two git spawns + the
    // provider-usage read so the footer shows up immediately instead of blocking
    // on them. The deferred refresh below fills git + usage right after.
    const now = Date.now();
    liveTps = tpsHold.value(tpsTracker.rate(now), now);
    const tempoReading = readTempo(ctx);
    const built = await buildState(pi, ctx, {
      now,
      settings,
      deferExpensive: true,
      ...(effort !== undefined ? { effort } : {}),
      ...(liveTps !== undefined ? { liveTps } : {}),
      ...(tempoReading !== undefined ? { tempo: tempoReading } : {}),
      ...(lastTurnMs !== undefined ? { lastTurnMs } : {}),
    });
    // A newer sessionStart (or a shutdown) ran while buildState() awaited: this
    // build is stale, so leave the newer session's state and timer untouched.
    if (generation !== sessionGeneration) return;
    state = built;
    requestRender?.();
    stopTimer();
    timer = setInterval(tick, REFRESH_INTERVAL_MS);
    // Deferred fill: git + provider usage, off the first-paint critical path.
    void deferredFill(generation).catch((error) => {
      const current = liveCtx;
      if (current === undefined || generation !== sessionGeneration) return;
      current.ui.notify(
        `sypi-statusline: initial refresh failed (${error instanceof Error ? error.message : String(error)})`,
        "warning",
      );
    });
  };

  const sessionShutdown = (_event: unknown, ctx: ExtensionContext): void => {
    stopTimer();
    resetWorking(ctx);
    sessionGeneration += 1;
    liveCtx = undefined;
  };

  const agentStart = (_event: unknown, ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    workStartedAt = Date.now();
    currentPhase = WAITING_FOR_MODEL;
    updateWorking(Date.now());
  };

  // tempo state machine: turn_start clears the ledger, message_start
  // resets the stall clock, message_end folds the message's tokens in. Latency
  // also anchors here (independent of the opt-in tempo ledger).
  const turnStart = (_event: unknown, ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    const now = Date.now();
    turnStartMs = now; // latency anchor
    if (workStartedAt === undefined) workStartedAt = now;
    currentPhase = WAITING_FOR_MODEL;
    updateWorking(now);
    if (tempoEnabled) tempo.turnStart(performance.now());
  };

  const messageStart = (_event: unknown, ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    if (workStartedAt === undefined) workStartedAt = Date.now();
    currentPhase = WAITING_FOR_MODEL;
    updateWorking(Date.now());
    if (tempoEnabled) tempo.messageStart(performance.now());
  };

  const messageEnd = (_event: unknown, ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui" || !tempoEnabled) return;
    tempo.messageEnd(performance.now());
  };

  const toolExecutionStart = (
    event: { toolName: string; args: unknown },
    ctx: ExtensionContext,
  ): void => {
    if (ctx.mode !== "tui") return;
    if (tempoEnabled) tempo.markToolCall(); // clamp this turn's rate, never learn from it
    currentTool = toolLabel(event.toolName, event.args);
    // follow: the basename[:line] the agent is touching (last file wins).
    const follow = extractFollow(event.args);
    if (follow !== undefined) currentFollow = follow;
    // egress ledger: record any host(s) this call touches, flagging the
    // FIRST newly-seen one (the first host not already in the ledger) — not
    // whichever host the call happened to list last, which may already be seen.
    let firstNewHost: string | undefined;
    for (const host of extractHosts(event.args)) {
      if (firstNewHost === undefined && !egressHosts.has(host)) firstNewHost = host;
      egressHosts.add(host);
    }
    lastEgressNew = firstNewHost !== undefined;
    if (firstNewHost !== undefined) lastEgressHost = firstNewHost;
    if (workStartedAt === undefined) workStartedAt = Date.now();
    updateWorking(Date.now());
    // follow/egress are render-time overlays — nudge a re-render so they appear now.
    requestRender?.();
  };

  const toolExecutionEnd = (_event: unknown, ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    currentTool = undefined;
    currentPhase = WAITING_FOR_MODEL;
    updateWorking(Date.now());
  };

  const turnEnd = async (_event: unknown, ctx: ExtensionContext): Promise<void> => {
    if (ctx.mode !== "tui") return;
    // fold this turn's wall-clock latency (turn_start→now); refresh (below)
    // rebuilds state so the latency segment picks it up.
    if (turnStartMs !== undefined) {
      lastTurnMs = Date.now() - turnStartMs;
      turnStartMs = undefined;
    }
    // Clear the sample window so the next turn starts fresh; the tps *display*
    // is held for TPS_HOLD_MS via tpsHold (refresh re-derives liveTps), so the
    // rate lingers past turn end instead of vanishing on the spot.
    tpsTracker.reset();
    // fold the final samples into a learned cap (stall-free non-tool
    // turns only), then the next turn_start clears the ledger for a fresh TTFT.
    learnFromTurn(ctx);
    // reset: drop the tool label + clock and restore SyPi's default
    // message unconditionally (a still-live subagent count returns on the
    // next tick — the reset is what "turn end" means for the indicator).
    // An aborted call never renders a settled card, so the turn boundary is
    // what guarantees the live set empties.
    resetWorking(ctx);
    await refresh(ctx);
  };

  const modelSelect = async (_event: unknown, ctx: ExtensionContext): Promise<void> => {
    if (ctx.mode === "tui") await refresh(ctx);
  };

  const thinkingLevelSelect = (event: { level: string }, ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    effort = event.level;
    // A refresh already awaiting buildState() carries the previous level, so it
    // must not commit over this one.
    refreshGeneration += 1;
    if (state !== undefined) {
      state = { ...state, effort: event.level };
      requestRender?.();
    }
  };

  const messageUpdate = (event: { message: unknown }, ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    const now = Date.now();
    const phase = assistantWorkingPhase(event.message);
    if (phase !== undefined) currentPhase = phase;
    updateWorking(now);
    if (state === undefined) return;
    tpsTracker.sample(event.message, now); // sample every update; renders stay throttled
    if (tempoEnabled) {
      const output = messageOutput(event.message);
      if (output !== undefined) tempo.messageUpdate(output, performance.now());
    }
    if (now - lastTpsAt < TPS_THROTTLE_MS) return;
    lastTpsAt = now;
    const subagentTps = readSubagentTps(ctx.sessionManager.getEntries(), now);
    const tempoReading = readTempo(ctx);
    const next: HudState = {
      ...state,
      ...(subagentTps !== undefined ? { subagentTps } : {}),
      ...(tempoReading !== undefined ? { tempo: tempoReading } : {}),
    };
    applyTps(next, now);
    state = next;
    requestRender?.();
  };

  /** Re-resolve the profile's statusline block (settings order editor writes)
   *  and repaint, without a full session reload. Falls back silently when no
   *  session context is live yet. */
  const refreshSettings = (): void => {
    const ctx = liveCtx;
    if (ctx === undefined) return;
    // A refresh already awaiting buildState() was built from the settings this
    // call replaces; supersede it so it cannot commit them back over the edit.
    refreshGeneration += 1;
    const profileStatusline = ctx.readScopedSettings("statusline");
    settings = readStatuslineSettings(profileStatusline, {
      onBadKey: (message) => ctx.ui.notify(`sypi-statusline: ${message}`, "warning"),
    });
    tempoEnabled = settings.tempo;
    if (state !== undefined) {
      state = {
        ...state,
        ...(settings.order.length > 0 ? { order: settings.order } : { order: undefined }),
      };
    }
    requestRender?.();
  };

  return {
    sessionStart,
    sessionShutdown,
    agentStart,
    turnStart,
    messageStart,
    messageEnd,
    messageUpdate,
    toolExecutionStart,
    toolExecutionEnd,
    turnEnd,
    modelSelect,
    thinkingLevelSelect,
    refreshSettings,
  };
}

/**
 * sypi-statusline/hud-format — the HUD's number vocabulary: bar geometry,
 * fill-level colors, and the compact duration/token forms. Pure functions over
 * primitives, so a segment builder never re-derives one of them inline.
 */
import { contextFillLevel, fillMeter, type ThemeColor } from "../../../extension-api.ts";
import { ICONS } from "./hud-types.ts";
import type { Thresholds } from "./usage.ts";

/** A `cells`-wide utilization bar (default 5 cells) — the core ▓░ fill meter. */
export function bar(utilization: number, cells: number = 5): string {
  return fillMeter(utilization / 100, cells);
}

/** Width-proportional bar cell count, clamped to [5, 20], so bars grow with the terminal. */
export function barCells(columns: number): number {
  return Math.max(5, Math.min(20, Math.round(columns / 12)));
}

/** Inline (line-2) bar cell count — smaller than full-width rows, clamped to [4, 8]. */
export function inlineBarCells(columns: number): number {
  return Math.max(4, Math.min(8, Math.round(columns / 24)));
}

/** Theme token for a subscription-window utilization percentage. */
export function usageColor(utilization: number): ThemeColor {
  if (utilization >= 90) return "error";
  if (utilization >= 70) return "warning";
  return "success";
}

/** Theme token for the context-window fill, via the shared `contextFillLevel` helper. */
export function contextColor(percent: number): ThemeColor {
  switch (contextFillLevel(percent)) {
    case "red":
      return "error";
    case "warn":
      return "warning";
    default:
      return "success";
  }
}

/** Matches the shared core zones so the meter's color matches the bare
 *  `context N%` cell until a profile overrides them. */
export const DEFAULT_CONTEXT_THRESHOLDS: Thresholds = { warn: 70, critical: 90 };

/** Reset countdown with a spaced reset icon: `<icon> 2h04` / `<icon> 40m` / `<icon> now`. */
export function formatReset(resetsAt: number | undefined, now: number): string {
  if (resetsAt === undefined) return "";
  const ms = resetsAt - now;
  if (Number.isNaN(ms) || ms <= 0) return `${ICONS.reset} now`;
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${ICONS.reset} ${h}h${String(m).padStart(2, "0")}` : `${ICONS.reset} ${m}m`;
}

/** Compact token count: 1200 → "1.2k", 340000 → "340k", 2500000 → "2.5M". */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** Session duration: `under 1m` / `23m` / `1h23m`. */
export function formatElapsed(ms: number): string {
  if (Number.isNaN(ms) || ms < 60_000) return "under 1m";
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** The `(+M)` tps suffix and main rate, or undefined when neither is present. */
export function tpsText(tps: number | undefined, sub: number | undefined): string | undefined {
  const hasMain = tps !== undefined;
  const hasSub = sub !== undefined && sub > 0;
  if (!hasMain && !hasSub) return undefined;
  const main = `${Math.round(tps ?? 0)} tok/s`;
  // `sub` is already a per-second rate (see readSubagentTps); round for display.
  return hasSub ? `${main} (+${formatTokens(Math.round(sub))})` : main;
}

/** A short duration for TTFT: `420ms` under a second, else `1.2s`. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Last-turn latency: `420ms` under a second, `12.3s` under a minute, else
 *  `1m03s` — longer range than {@link formatDuration} since a turn can run minutes. */
export function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

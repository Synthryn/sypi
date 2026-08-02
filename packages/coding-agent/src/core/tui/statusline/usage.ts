/**
 * sypi-statusline/usage — the usage vocabulary shared by the HUD footer and the
 * `/usage` board. Accounting belongs to package runtime; this only turns a
 * host snapshot into something HUD can draw. Every time-dependent judgement
 * (countdown, expiry, staleness) is left to render, so a footer that has not
 * rebuilt ages honestly instead of freezing a number that stopped being true.
 */
import type {
  ThemeColor,
  UsageSurface,
  UsageSurfaceRow,
  UsageThresholds,
} from "@synthryn/sypi-coding-agent/extension-api";

/**
 * Per-segment warn/critical thresholds (percent). A value ≥ `critical` colors a
 * segment red, ≥ `warn` amber, else green — see {@link thresholdColor}. Sourced
 * from the active profile so a night profile can run quieter.
 */
export interface Thresholds {
  warn: number;
  critical: number;
}

/** Statusline historical split, fallback when neither `statusline` block nor
 *  package snapshot states one. */
export const DEFAULT_USAGE_THRESHOLDS: Thresholds = { warn: 70, critical: 90 };

/** Theme token for a percentage against tunable warn/critical thresholds. */
export function thresholdColor(percent: number, thresholds: Thresholds): ThemeColor {
  if (percent >= thresholds.critical) return "error";
  if (percent >= thresholds.warn) return "warning";
  return "success";
}

export interface UsageProvider {
  id: string;
  label: string;
  icon: string;
}

/** Snapshot window names → short labels a surface draws, in display order. */
const WINDOW_LABELS: Record<string, string> = { fiveHour: "5h", sevenDay: "7d" };
const WINDOW_ORDER = Object.keys(WINDOW_LABELS);

/** Short label for a snapshot window; an unknown window keeps its own name, so a
 *  provider that starts reporting a new window needs no code change here. */
export function windowLabel(name: string): string {
  return WINDOW_LABELS[name] ?? name;
}

/** Known windows first in declared order, then anything else alphabetically. */
function windowRank(name: string): number {
  const known = WINDOW_ORDER.indexOf(name);
  return known < 0 ? WINDOW_ORDER.length : known;
}

// ── reading one provider ────────────────────────────────────────────────────

export interface UsageWindowCell {
  /** Short display label (`5h`, `7d`, or snapshot's own window name). */
  label: string;
  utilization: number;
  /** Epoch ms the window resets; absent when the provider reports none. */
  resetsAt?: number;
}

/** One provider's snapshot reading, carried on HUD state between rebuilds. */
export interface UsageReading {
  label: string;
  icon?: string;
  windows: UsageWindowCell[];
  /**
   * Best known epoch ms of the reading behind `windows`: the live fetcher's own
   * timestamp when it supplied one, else the build time — which can only
   * under-state age, so {@link readingStale} never trusts it alone.
   */
  observedAt: number;
  /** Package runtime already judged reading stale when state was built. */
  wasStale: boolean;
  /** Epoch ms the provider told us to back off until (live blocks only). */
  blockedUntil?: number;
}

/**
 * Whether a reading is stale NOW rather than merely when state was last built.
 * Package verdict is OR'd in and never overridden, so a record left over
 * from an earlier session reads as stale even though `observedAt` is a guess.
 */
export function readingStale(reading: UsageReading, now: number, freshnessMs: number): boolean {
  return reading.wasStale || now - reading.observedAt > freshnessMs;
}

/** A passed reset means the quota refilled, so the stored utilization no
 *  longer describes headroom. */
export function windowExpired(cell: UsageWindowCell, now: number): boolean {
  return cell.resetsAt !== undefined && now >= cell.resetsAt;
}

export function remainingMs(until: number | undefined, now: number): number | undefined {
  if (until === undefined) return undefined;
  const ms = until - now;
  return ms > 0 ? ms : undefined;
}

export function nextReset(cells: readonly UsageWindowCell[], now: number): number | undefined {
  let soonest: number | undefined;
  for (const cell of cells) {
    if (remainingMs(cell.resetsAt, now) === undefined) continue;
    if (soonest === undefined || (cell.resetsAt ?? 0) < soonest) soonest = cell.resetsAt;
  }
  return soonest;
}

/** The soonest live back-off, in ms — the one state a surface never hides. */
export function blockedFor(readings: readonly UsageReading[], now: number): number | undefined {
  let soonest: number | undefined;
  for (const reading of readings) {
    const ms = remainingMs(reading.blockedUntil, now);
    if (ms !== undefined && (soonest === undefined || ms < soonest)) soonest = ms;
  }
  return soonest;
}

/** The worst live window across every provider, with whether that reading is
 *  stale. Expired windows are skipped: a refilled quota is not the constraint. */
export function usagePeak(
  readings: readonly UsageReading[],
  now: number,
  freshnessMs: number,
): { utilization: number; stale: boolean } | undefined {
  let peak: { utilization: number; stale: boolean } | undefined;
  for (const reading of readings) {
    const stale = readingStale(reading, now, freshnessMs);
    for (const cell of reading.windows) {
      if (windowExpired(cell, now)) continue;
      if (peak === undefined || cell.utilization > peak.utilization) {
        peak = { utilization: cell.utilization, stale };
      }
    }
  }
  return peak;
}

/** Turn one snapshot row into a footer reading, or undefined when the provider
 *  has nothing to say — no windows recorded and no live block. */
export function usageReading(row: UsageSurfaceRow): UsageReading | undefined {
  const windows = row.items
    .flatMap((item) => (item.kind === "window" ? [item] : []))
    .slice()
    .sort((a, b) => windowRank(a.name) - windowRank(b.name) || a.name.localeCompare(b.name))
    .map((window) => ({
      label: windowLabel(window.name),
      utilization: window.utilization,
      ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
    }));
  if (windows.length === 0 && row.blockedUntil === undefined) return undefined;
  return {
    label: row.label,
    windows,
    observedAt: row.observedAt,
    wasStale: row.items.some((item) => item.stale),
    ...(row.icon !== "" ? { icon: row.icon } : {}),
    ...(row.blockedUntil !== undefined ? { blockedUntil: row.blockedUntil } : {}),
  };
}

export function footerReadings(surface: UsageSurface): UsageReading[] {
  return surface.rows.flatMap((row) => {
    const reading = usageReading(row);
    return reading === undefined ? [] : [reading];
  });
}

/** Level thresholds for surfaces: explicit `statusline` override wins,
 *  otherwise package snapshot owns them — never two competing sources. */
export function resolveThresholds(config: UsageThresholds, override?: Thresholds): Thresholds {
  return override ?? { warn: config.warn, critical: config.critical };
}

/** Freshness budget behind every `stale` verdict a surface renders. */
export const DEFAULT_USAGE_FRESHNESS_MS = 600_000;

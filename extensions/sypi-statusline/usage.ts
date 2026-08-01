/**
 * sypi-statusline/usage — the usage vocabulary shared by the HUD footer and the
 * `/usage` board. Accounting belongs to core's ledger; this only turns a
 * snapshot into something a surface can draw. Every time-dependent judgement
 * (countdown, expiry, staleness) is left to render, so a footer that has not
 * rebuilt ages honestly instead of freezing a number that stopped being true.
 */
import type { ThemeColor, UsageSnapshot } from "@synthryn/sypi-coding-agent";
import {
  DEFAULT_LEDGER_CONFIG,
  ledgerProviders,
  ledgerSnapshot,
  readLedger,
  readLedgerConfig,
  type LedgerConfig,
  type LedgerSnapshot,
} from "../../core/usage-ledger.ts";
import { getUsage } from "../../core/usage.ts";

/**
 * Per-segment warn/critical thresholds (percent). A value ≥ `critical` colors a
 * segment red, ≥ `warn` amber, else green — see {@link thresholdColor}. Sourced
 * from the active profile so a night profile can run quieter.
 */
export interface Thresholds {
  warn: number;
  critical: number;
}

/** The statusline's own historical split, kept as the fallback when neither the
 *  `statusline` block nor the ledger's config states one. */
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

/** Ledger window names → the short labels a surface draws, in display order. */
const WINDOW_LABELS: Record<string, string> = { fiveHour: "5h", sevenDay: "7d" };
const WINDOW_ORDER = Object.keys(WINDOW_LABELS);

/** Short label for a ledger window; an unknown window keeps its own name, so a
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
  /** Short display label (`5h`, `7d`, or the ledger's own window name). */
  label: string;
  utilization: number;
  /** Epoch ms the window resets; absent when the provider reports none. */
  resetsAt?: number;
}

/** One provider's ledger reading, carried on HUD state between rebuilds. */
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
  /** The ledger already judged this reading stale when the state was built. */
  wasStale: boolean;
  /** Epoch ms the provider told us to back off until (live blocks only). */
  blockedUntil?: number;
}

/**
 * Whether a reading is stale NOW rather than merely when state was last built.
 * The ledger's verdict is OR'd in and never overridden, so a record left over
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

// ── reading the ledger ──────────────────────────────────────────────────────

/** One provider's snapshot plus what a surface needs to label and age it. */
export interface UsageSurfaceRow {
  id: string;
  label: string;
  icon: string;
  snapshot: LedgerSnapshot;
  observedAt: number;
}

export interface UsageSurface {
  rows: UsageSurfaceRow[];
  config: LedgerConfig;
}

/** Adapt package-owned snapshots to the statusline's existing board model. */
export function usageSurfaceFromSnapshot(snapshot: UsageSnapshot): UsageSurface {
  return {
    config: {
      windows: [],
      warn: snapshot.warnAt,
      critical: snapshot.criticalAt,
      freshnessMs: snapshot.freshnessMs,
    },
    rows: snapshot.providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      icon: provider.icon ?? "",
      observedAt: provider.observedAt,
      snapshot: {
        provider: provider.id,
        windows: provider.items
          .filter((item) => item.kind === "window")
          .map((item) => ({
            provider: provider.id,
            window: item.name,
            utilization: item.utilization,
            peakUtilization: item.peakUtilization,
            rollovers: item.rollovers,
            stale: item.stale,
            expired: item.expired,
            level: item.expired
              ? "ok"
              : item.utilization >= snapshot.criticalAt
                ? "critical"
                : item.utilization >= snapshot.warnAt
                  ? "warn"
                  : "ok",
            ...(item.resetsAt === undefined ? {} : { resetsAt: item.resetsAt }),
          })),
        limits: provider.items
          .filter((item) => item.kind === "limit")
          .map((item) => ({
            provider: provider.id,
            scope: item.name,
            stale: item.stale,
            expired: item.expired,
            ...(item.limit === undefined ? {} : { limit: item.limit }),
            ...(item.remaining === undefined ? {} : { remaining: item.remaining }),
            ...(item.remainingFraction === undefined
              ? {}
              : { remainingFraction: item.remainingFraction }),
            ...(item.status === undefined ? {} : { status: item.status }),
            ...(item.resetsAt === undefined ? {} : { resetsAt: item.resetsAt }),
          })),
        blocked: provider.blockedUntil !== undefined,
        ...(provider.blockedUntil === undefined ? {} : { blockedUntil: provider.blockedUntil }),
      },
    })),
  };
}

/** Roster order first, then any provider only the ledger has heard of. */
function surfaceProviders(
  providers: readonly UsageProvider[],
  ledgerIds: string[],
): UsageProvider[] {
  const known = new Set(providers.map((provider) => provider.id));
  const extra = ledgerIds.filter((id) => !known.has(id)).map((id) => ({ id, label: id, icon: "" }));
  return [...providers, ...extra];
}

/**
 * Fetch every roster provider live — which folds the result into the ledger —
 * then read the ledger back once. The ledger is what the surfaces draw, so a
 * provider whose fetch just failed still shows its last durable reading rather
 * than vanishing, and one disk read serves every provider.
 */
export async function readUsageSurface(
  providers: readonly UsageProvider[],
  cwd: string | undefined,
  now: number,
  projectTrusted = false,
): Promise<UsageSurface> {
  const fetchedAt = new Map<string, number>();
  for (const provider of providers) {
    const live = await getUsage(provider.id);
    if (live !== undefined) fetchedAt.set(provider.id, live.fetchedAt);
  }
  const config = readLedgerConfig(cwd, projectTrusted);
  const ledger = readLedger();
  const rows = surfaceProviders(providers, ledgerProviders(ledger)).map((provider) => ({
    id: provider.id,
    label: provider.label,
    icon: provider.icon,
    snapshot: ledgerSnapshot(provider.id, now, { config, ledger }),
    observedAt: fetchedAt.get(provider.id) ?? now,
  }));
  return { rows, config };
}

/** Turn one snapshot row into a footer reading, or undefined when the provider
 *  has nothing to say — no windows recorded and no live block. */
export function usageReading(row: UsageSurfaceRow): UsageReading | undefined {
  const { snapshot } = row;
  if (snapshot.windows.length === 0 && !snapshot.blocked) return undefined;
  const windows = snapshot.windows
    .toSorted(
      (a, b) => windowRank(a.window) - windowRank(b.window) || a.window.localeCompare(b.window),
    )
    .map((window) => ({
      label: windowLabel(window.window),
      utilization: window.utilization,
      ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
    }));
  return {
    label: row.label,
    windows,
    observedAt: row.observedAt,
    wasStale: snapshot.windows.some((window) => window.stale),
    ...(row.icon !== "" ? { icon: row.icon } : {}),
    ...(snapshot.blocked && snapshot.blockedUntil !== undefined
      ? { blockedUntil: snapshot.blockedUntil }
      : {}),
  };
}

export function footerReadings(surface: UsageSurface): UsageReading[] {
  return surface.rows.flatMap((row) => {
    const reading = usageReading(row);
    return reading === undefined ? [] : [reading];
  });
}

/** Level thresholds for the surfaces: an explicit `statusline` override wins,
 *  otherwise the ledger's own config owns them — never two competing sources. */
export function resolveThresholds(config: LedgerConfig, override?: Thresholds): Thresholds {
  return override ?? { warn: config.warn, critical: config.critical };
}

/** Freshness budget behind every `stale` verdict a surface renders. */
export const DEFAULT_USAGE_FRESHNESS_MS = DEFAULT_LEDGER_CONFIG.freshnessMs;

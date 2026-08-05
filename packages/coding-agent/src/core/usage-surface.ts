import type { ThemeColor } from "../extension-api.ts";
import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { UsageSnapshot, UsageSnapshotItem } from "./usage-snapshot.ts";

/** Per-surface thresholds supplied by the host-owned usage snapshot. */
export interface UsageThresholds {
  readonly warn: number;
  readonly critical: number;
}

/** Storage-neutral item data ready for a usage surface to render. */
export interface UsageSurfaceRow {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly observedAt: number;
  readonly blockedUntil?: number;
  readonly items: readonly UsageSnapshotItem[];
}

/** Snapshot data plus display thresholds, without ledger storage details. */
export interface UsageSurface {
  readonly rows: readonly UsageSurfaceRow[];
  readonly thresholds: UsageThresholds;
  readonly freshnessMs: number;
  /** Set when the source ledger could not be read; distinct from an empty `rows`. */
  readonly warning?: string;
}

/** Adapt a host snapshot once so boards and summaries share one storage-neutral model. */
export function usageSurfaceFromSnapshot(snapshot: UsageSnapshot): UsageSurface {
  return {
    rows: snapshot.providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      icon: provider.icon ?? "",
      observedAt: provider.observedAt,
      items: provider.items,
      ...(provider.blockedUntil === undefined ? {} : { blockedUntil: provider.blockedUntil }),
    })),
    thresholds: { warn: snapshot.warnAt, critical: snapshot.criticalAt },
    freshnessMs: snapshot.freshnessMs,
    ...(snapshot.warning === undefined ? {} : { warning: snapshot.warning }),
  };
}

/** Known subscription windows keep compact labels; future names remain visible. */
export function usageWindowLabel(name: string): string {
  return name === "fiveHour" ? "5h" : name === "sevenDay" ? "7d" : name;
}

/** One-line provider reading used by command fast paths and non-interactive hosts. */
export function usageProviderSummary(
  snapshot: UsageSnapshot,
  providerId: string,
): string | undefined {
  const provider = snapshot.providers.find((candidate) => candidate.id === providerId);
  if (provider === undefined) return undefined;
  const readings = provider.items.map((item) => {
    if (item.kind === "window")
      return `${usageWindowLabel(item.name)} ${Math.round(item.utilization)}%`;
    if (item.remaining !== undefined)
      return item.limit === undefined
        ? `${item.name} ${item.remaining} left`
        : `${item.name} ${item.remaining}/${item.limit} left`;
    return item.status === undefined ? item.name : `${item.name} ${item.status}`;
  });
  return readings.length === 0
    ? `${provider.label}: no usage recorded`
    : `${provider.label} ${readings.join(" · ")}`;
}

/** Remaining live duration, absent once a reset or back-off has passed. */
export function remainingUsageMs(until: number | undefined, now: number): number | undefined {
  if (until === undefined) return undefined;
  const ms = until - now;
  return ms > 0 ? ms : undefined;
}

/** Theme severity for a percentage against supplied warning thresholds. */
export function usageThresholdColor(percent: number, thresholds: UsageThresholds): ThemeColor {
  if (percent >= thresholds.critical) return "error";
  if (percent >= thresholds.warn) return "warning";
  return "success";
}

/** Compact visual meter for a usage percentage. */
export function fillUsageMeter(ratio: number, cells: number): string {
  const total = Math.max(0, Math.floor(cells));
  const normalized = Number.isFinite(ratio) ? ratio : 0;
  const filled = Math.max(0, Math.min(total, Math.round(normalized * total)));
  return "▓".repeat(filled) + "░".repeat(total - filled);
}

/** Pad a rendered label to a visible-column width. */
export function padUsageLabel(text: string, width: number): string {
  const padding = Math.max(0, Math.floor(width) - visibleWidth(text));
  return padding === 0 ? text : text + " ".repeat(padding);
}

/** Clamp board lines at their rendered width, including ANSI and wide glyphs. */
export function clampUsageLines(lines: readonly string[], width: number): string[] {
  const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  return lines.map((line) =>
    visibleWidth(line) <= columns ? line : truncateToWidth(line, columns, "…"),
  );
}

/** Visible row budget shared by usage boards in interactive and headless hosts. */
export function usageBoardRowBudget(rows: number | undefined = process.stdout.rows): number {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) return 12;
  return Math.min(12, Math.max(3, Math.floor(rows) - 7));
}

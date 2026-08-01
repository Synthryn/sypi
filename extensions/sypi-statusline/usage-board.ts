/**
 * sypi-statusline/usage-board — the `/usage` board: where the subscription
 * windows stand before a long run, not after being cut off mid-task. Reads the
 * core usage ledger through its snapshot API only; the storage shape never
 * reaches here. Keyboard and mouse are equal: ↑↓ or wheel move, enter or click
 * expands, and every state is reachable either way.
 */
import {
  createUsageBoardLifecycle,
  clampUsageLines,
  fillUsageMeter,
  padUsageLabel,
  remainingUsageMs,
  usageBoardRowBudget,
  usageThresholdColor,
  usageWindowLabel,
  type ThemeColor,
  type UsageSurface,
  type UsageSurfaceRow,
  type UsageThresholds,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { Component } from "@synthryn/sypi-tui";
import { Key, matchesKey, truncateToWidth } from "@synthryn/sypi-tui";

/** Paint one theme token onto text (real: `theme.fg`; test: a marker fn). */
export type Fg = (color: ThemeColor, text: string) => string;

export const USAGE_LEGEND = "↑↓ move · enter expand · r refresh · q/esc close";

/** Named so the empty state says what to do, not just that there is nothing. */
export const USAGE_EMPTY =
  "no usage recorded yet - sign in to a subscription provider and run a turn";

/** Below this width the reset column drops; below {@link METER_MIN} the meter does too. */
const RESET_MIN = 46;
const METER_MIN = 28;
const LABEL_COL = 6;
const METER_CELLS = 12;
const NARROW_METER_CELLS = 6;

// ── row model ───────────────────────────────────────────────────────────────

interface WindowItem {
  readonly kind: "window";
  readonly label: string;
  readonly utilization: number;
  readonly peakUtilization: number;
  readonly rollovers: number;
  readonly resetsAt?: number;
  readonly stale: boolean;
  readonly expired: boolean;
}

interface LimitItem {
  readonly kind: "limit";
  readonly label: string;
  readonly limit?: number;
  readonly remaining?: number;
  readonly remainingFraction?: number;
  readonly status?: string;
  readonly resetsAt?: number;
  readonly stale: boolean;
  readonly expired: boolean;
}

export type UsageItem = WindowItem | LimitItem;

/** One provider's section of the board. */
export interface UsageGroup {
  readonly label: string;
  readonly icon: string;
  /** Milliseconds of live back-off left, absent when the provider is not blocked. */
  readonly blockedMs?: number;
  readonly items: UsageItem[];
}

/** Usage-board-local mouse seam; host mounting owns byte decoding and routing. */
export interface UsageMouseTarget {
  hitTest(row: number): number | undefined;
  scrollBy(delta: -1 | 1): void;
  hover(index: number): void;
  activate(index: number): void;
}

function windowItems(row: UsageSurfaceRow): WindowItem[] {
  return row.items.flatMap((item): WindowItem[] =>
    item.kind !== "window"
      ? []
      : [
          {
            kind: "window" as const,
            label: usageWindowLabel(item.name),
            utilization: item.utilization,
            peakUtilization: item.peakUtilization,
            rollovers: item.rollovers,
            stale: item.stale,
            expired: item.expired,
            ...(item.resetsAt !== undefined ? { resetsAt: item.resetsAt } : {}),
          },
        ],
  );
}

function limitItems(row: UsageSurfaceRow): LimitItem[] {
  return row.items.flatMap((item): LimitItem[] =>
    item.kind !== "limit"
      ? []
      : [
          {
            kind: "limit" as const,
            label: item.name,
            stale: item.stale,
            expired: item.expired,
            ...(item.limit !== undefined ? { limit: item.limit } : {}),
            ...(item.remaining !== undefined ? { remaining: item.remaining } : {}),
            ...(item.remainingFraction !== undefined
              ? { remainingFraction: item.remainingFraction }
              : {}),
            ...(item.status !== undefined ? { status: item.status } : {}),
            ...(item.resetsAt !== undefined ? { resetsAt: item.resetsAt } : {}),
          },
        ],
  );
}

/** Provider sections in surface order; a provider with nothing recorded is dropped. */
export function buildUsageGroups(surface: UsageSurface, now: number): UsageGroup[] {
  const groups: UsageGroup[] = [];
  for (const row of surface.rows) {
    const items: UsageItem[] = [...windowItems(row), ...limitItems(row)];
    const blockedMs = remainingUsageMs(row.blockedUntil, now);
    if (items.length === 0 && blockedMs === undefined) continue;
    groups.push({
      label: row.label,
      icon: row.icon,
      items,
      ...(blockedMs !== undefined ? { blockedMs } : {}),
    });
  }
  return groups;
}

// ── formatting ──────────────────────────────────────────────────────────────

/** A duration the board can read at a glance: `45s`, `12m`, `2h04`, `3d04`. */
export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, "0")}`;
  return `${Math.floor(hours / 24)}d${String(hours % 24).padStart(2, "0")}`;
}

function percent(value: number): string {
  return `${Math.round(value)}%`;
}

/** `940/1000 left`, dropping the denominator once the frame cannot hold it. */
function countText(item: LimitItem, width: number): string {
  if (item.remaining === undefined) return item.status ?? "no count reported";
  return item.limit === undefined || width < METER_MIN
    ? `${item.remaining} left`
    : `${item.remaining}/${item.limit} left`;
}

/** The fraction an item's meter fills, or undefined when it has no meter. */
function meterRatio(item: UsageItem): number | undefined {
  if (item.kind === "window") return item.utilization / 100;
  // A limit bucket meters how much is GONE, so a fuller bar reads as more used
  // in both row kinds rather than inverting meaning halfway down the board.
  return item.remainingFraction === undefined ? undefined : 1 - item.remainingFraction;
}

function itemLevel(item: UsageItem, thresholds: UsageThresholds): ThemeColor {
  if (item.expired || item.stale) return "muted";
  const ratio = meterRatio(item);
  return ratio === undefined ? "muted" : usageThresholdColor(ratio * 100, thresholds);
}

/** The right-hand value: a percent, a remaining count, or why there is neither. */
function itemValue(item: UsageItem, width: number): string {
  if (item.expired) return "refilled";
  if (item.kind === "window") return percent(item.utilization);
  return countText(item, width);
}

// ── row rendering ───────────────────────────────────────────────────────────

interface RowStyle {
  readonly fg: Fg;
  readonly thresholds: UsageThresholds;
  readonly now: number;
  /** Shared label column, sized once per render from every visible label. */
  readonly labelCol: number;
}

function meterCells(width: number): number {
  return width >= RESET_MIN ? METER_CELLS : NARROW_METER_CELLS;
}

/**
 * The label column: wide enough for the longest label present — a rate-limit
 * scope is far longer than `5h` — but never more than a third of the frame,
 * so the number it labels still has room.
 */
function labelColumn(items: readonly UsageItem[], width: number): number {
  const longest = Math.max(LABEL_COL, ...items.map((item) => item.label.length));
  return Math.max(LABEL_COL, Math.min(longest, Math.floor(width / 3)));
}

/**
 * One item row: cursor, label, meter, value, reset. Columns drop right-to-left
 * as the frame narrows — reset first, then the meter — so 20 columns still
 * carries the label and the number, which is the whole point of the row.
 */
function renderItem(item: UsageItem, focused: boolean, width: number, style: RowStyle): string {
  const { fg, thresholds, now, labelCol } = style;
  const cursor = focused ? fg("accent", "→ ") : "  ";
  const label = padUsageLabel(truncateToWidth(item.label, labelCol, "…"), labelCol);
  const parts = [cursor, fg(focused ? "accent" : "text", label)];
  const ratio = meterRatio(item);
  if (width >= METER_MIN && ratio !== undefined && !item.expired) {
    parts.push(" ", fg(itemLevel(item, thresholds), fillUsageMeter(ratio, meterCells(width))));
  }
  parts.push(" ", fg(item.stale || item.expired ? "muted" : "text", itemValue(item, width)));
  if (item.stale && !item.expired) parts.push(fg("warning", " stale"));
  const reset = remainingUsageMs(item.resetsAt, now);
  if (width >= RESET_MIN && reset !== undefined) {
    parts.push(fg("dim", `  resets ${formatSpan(reset)}`));
  }
  return parts.join("");
}

/** The focused row's detail: what a single sample cannot tell you. */
function renderDetail(item: UsageItem, width: number, style: RowStyle): string {
  const { fg, now } = style;
  const facts: string[] = [];
  if (item.kind === "window") {
    facts.push(`peak ${percent(item.peakUtilization)} this window`);
    if (item.rollovers > 0) facts.push(`${item.rollovers} rollovers seen`);
  } else if (item.status !== undefined) {
    facts.push(`status ${item.status}`);
  }
  const reset = remainingUsageMs(item.resetsAt, now);
  if (reset !== undefined && width < RESET_MIN) facts.push(`resets ${formatSpan(reset)}`);
  if (item.expired) facts.push("window reset - not re-read yet");
  if (item.stale && !item.expired) facts.push("reading is older than the freshness budget");
  return `    ${fg("dim", facts.length === 0 ? "nothing further recorded" : facts.join(" · "))}`;
}

function renderGroupHeader(group: UsageGroup, width: number, fg: Fg): string {
  const name =
    group.icon === "" || width < METER_MIN ? group.label : `${group.icon} ${group.label}`;
  if (group.blockedMs === undefined) return fg("accent", name);
  return `${fg("accent", name)}  ${fg("error", `blocked - retry in ${formatSpan(group.blockedMs)}`)}`;
}

// ── the board ───────────────────────────────────────────────────────────────

/** Rendered lines plus where each focusable item landed, for the mouse hit-test. */
interface Painted {
  lines: string[];
  /** Line index → item index; every other line maps to undefined. */
  rowMap: Array<number | undefined>;
}

export interface UsageBoardDeps {
  surface: UsageSurface;
  thresholds: UsageThresholds;
  fg: Fg;
  now: () => number;
  /** Re-fetch and re-read the ledger; rejects with the failure to surface. */
  refresh: () => Promise<UsageSurface>;
  /** Repaint after async work resolves outside a keypress. */
  requestRender: () => void;
  done: () => void;
}

/** A board component with the mouse seam `mountBoard` wires when it is present. */
export type UsageBoard = Component & { readonly mouseTarget: UsageMouseTarget };

/**
 * The `/usage` board. Focus moves over every window and rate-limit bucket the
 * ledger holds; the focused row expands in place. `r` refetches, and a failed
 * refetch says so verbatim rather than silently showing the old numbers as new.
 */
export function createUsageBoard(deps: UsageBoardDeps): UsageBoard {
  const { fg, now, requestRender, done } = deps;
  const visible = usageBoardRowBudget();
  let thresholds = deps.thresholds;
  let selected = 0;
  let offset = 0;
  let painted: Painted = { lines: [], rowMap: [] };
  const lifecycle = createUsageBoardLifecycle({
    initial: deps.surface,
    refresh: deps.refresh,
    requestRender,
    onRefreshed: (surface) => {
      thresholds = surface.thresholds;
    },
  });

  const flatItems = (): UsageItem[] =>
    buildUsageGroups(lifecycle.current(), now()).flatMap((group) => group.items);

  const moveBy = (delta: number): void => {
    const count = flatItems().length;
    if (count === 0) return;
    selected = Math.min(count - 1, Math.max(0, selected + delta));
    if (selected < offset) offset = selected;
    else if (selected >= offset + visible) offset = selected - visible + 1;
  };

  const startRefresh = (): void => {
    const refresh = lifecycle.refresh();
    if (refresh === undefined) return;
    void refresh.then(() => {
      selected = Math.min(selected, Math.max(0, flatItems().length - 1));
      return undefined;
    });
  };

  const headerLines = (width: number): string[] => {
    if (lifecycle.isRefreshing()) return [fg("muted", "refreshing")];
    const failure = lifecycle.refreshError();
    if (failure !== undefined) return [fg("warning", `refresh failed - ${failure}`)];
    const groups = buildUsageGroups(lifecycle.current(), now());
    if (groups.length === 0) return clampUsageLines([fg("dim", USAGE_EMPTY)], width);
    return [];
  };

  const paint = (width: number): Painted => {
    const groups = buildUsageGroups(lifecycle.current(), now());
    const style: RowStyle = {
      fg,
      thresholds,
      now: now(),
      labelCol: labelColumn(
        groups.flatMap((group) => group.items),
        width,
      ),
    };
    const lines: string[] = [];
    const rowMap: Array<number | undefined> = [];
    const push = (line: string, item?: number): void => {
      lines.push(line);
      rowMap.push(item);
    };
    for (const line of headerLines(width)) push(line);
    let index = 0;
    for (const group of groups) {
      if (index >= offset + visible) break;
      // Draw a section header once at least one of its rows is on screen — and
      // always for a group that has no rows, since a block notice IS its header.
      if (group.items.length === 0 || index + group.items.length > offset) {
        push(renderGroupHeader(group, width, fg));
      }
      for (const item of group.items) {
        const current = index;
        index += 1;
        if (current < offset || current >= offset + visible) continue;
        const focused = current === selected;
        push(renderItem(item, focused, width, style), current);
        if (focused) push(renderDetail(item, width, style));
      }
    }
    if (index > visible) {
      push(fg("dim", `  (${Math.min(offset + visible, index)}/${index})`));
    }
    return { lines: clampUsageLines(lines, width), rowMap };
  };

  const focus = (index: number): void => {
    if (index < 0 || index >= flatItems().length) return;
    moveBy(index - selected);
  };

  const mouseTarget: UsageMouseTarget = {
    hitTest: (row) => painted.rowMap[row],
    scrollBy: (delta) => moveBy(delta),
    hover: (index) => focus(index),
    activate: (index) => focus(index),
  };

  return {
    mouseTarget,
    render(width: number): string[] {
      painted = paint(width);
      return painted.lines;
    },
    handleInput(data: string): void {
      if (matchesKey(data, Key.escape)) done();
      else if (data === "r") startRefresh();
      else if (matchesKey(data, Key.up)) moveBy(-1);
      else if (matchesKey(data, Key.down)) moveBy(1);
      else if (matchesKey(data, Key.pageUp)) moveBy(-visible);
      else if (matchesKey(data, Key.pageDown)) moveBy(visible);
    },
    invalidate(): void {
      painted = { lines: [], rowMap: [] };
    },
  };
}

// ── the no-UI readout ───────────────────────────────────────────────────────

/**
 * One plain line for a host with no interactive UI, and for the `/usage <provider>`
 * fast path. Says where the window stands, or why it cannot say.
 */
export function usageSummaryLine(surface: UsageSurface, now: number): string {
  const groups = buildUsageGroups(surface, now);
  if (groups.length === 0) return `usage: ${USAGE_EMPTY}`;
  const parts = groups.map((group) => {
    if (group.blockedMs !== undefined) {
      return `${group.label} blocked - retry in ${formatSpan(group.blockedMs)}`;
    }
    const windows = group.items.filter((item): item is WindowItem => item.kind === "window");
    if (windows.length === 0) return `${group.label} no windows recorded`;
    const cells = windows.map((window) => {
      const value = window.expired ? "refilled" : percent(window.utilization);
      return `${window.label} ${value}${window.stale ? " stale" : ""}`;
    });
    const reset = windows
      .map((window) => remainingUsageMs(window.resetsAt, now))
      .filter((ms): ms is number => ms !== undefined)
      .toSorted((a, b) => a - b)[0];
    const tail = reset === undefined ? "" : ` · resets ${formatSpan(reset)}`;
    return `${group.label} ${cells.join(" · ")}${tail}`;
  });
  return `usage: ${parts.join("  |  ")}`;
}

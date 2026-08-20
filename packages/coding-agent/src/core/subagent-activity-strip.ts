import { Key, matchesKey, type Component, type RenderContext } from "@synthryn/sypi-tui";
import { clampLines, truncateToWidth } from "./tui/width.ts";
import type { SubagentStatus } from "./subagent-facade.ts";

const WIDE_ROWS = 3;
const NARROW_ROWS = 2;
const NARROW_WIDTH = 40;
const META_WIDTH = 56;

export type SubagentActivityStatus = SubagentStatus;

export interface SubagentActivityRecord {
  /** Stable child identity. Present when the host exposes manager records. */
  readonly id?: string;
  readonly name: string;
  readonly task: string;
  readonly status: SubagentActivityStatus;
  readonly startedAt: number;
  /** Latest observed child activity. Never synthesized from elapsed time. */
  readonly latestActivity?: string;
  /** Latest observed tool name, only when the child reported one. */
  readonly tool?: string;
  /** Counted child tool calls, if the host keeps that accounting. */
  readonly toolCalls?: number;
  /** Last observed activity timestamp, used only for canonical ordering. */
  readonly lastActivityAt?: number;
  /** Completion timestamp for settled history ordering. */
  readonly finishedAt?: number;
  /** Operator-controlled position from the live workspace. */
  readonly displayOrder?: number;
}

export interface SubagentActivitySnapshot {
  /** Persona running the parent turn, independent from child records. */
  readonly currentPersona?: string;
  readonly active: readonly SubagentActivityRecord[];
  /** All known child records in canonical display order. */
  readonly timeline?: readonly SubagentActivityRecord[];
}

/** Host-neutral input for the package-owned subagent activity read model. */
export interface SubagentActivitySourceRecord extends SubagentActivityRecord {
  readonly id: string;
}

export interface SubagentActivitySnapshotOptions {
  readonly currentPersona?: string;
  readonly records: readonly SubagentActivitySourceRecord[];
}

export type SubagentActivityForeground = (color: SubagentActivityColor, text: string) => string;

export interface SubagentActivityStripOptions {
  readonly snapshot: () => SubagentActivitySnapshot;
  readonly now: () => number;
  readonly fg: SubagentActivityForeground;
  /** Opens same details surface advertised by the global Alt+A shortcut. */
  readonly onOpen: () => void;
}

export type SubagentActivityColor = "accent" | "dim" | "error" | "success" | "syntaxType";

function displayPriority(status: SubagentActivityStatus): number {
  switch (status) {
    case "needs-approval":
      return 0;
    case "running":
      return 1;
    case "done":
    case "failed":
    case "canceled":
      return 2;
  }
}

function activityStamp(record: SubagentActivitySourceRecord): number {
  return record.lastActivityAt ?? record.finishedAt ?? record.startedAt;
}

function compareActivityRecords(
  left: SubagentActivitySourceRecord,
  right: SubagentActivitySourceRecord,
): number {
  const priority = displayPriority(left.status) - displayPriority(right.status);
  if (priority !== 0) return priority;
  const order =
    (left.displayOrder ?? Number.MAX_SAFE_INTEGER) -
    (right.displayOrder ?? Number.MAX_SAFE_INTEGER);
  if (order !== 0) return order;
  const recent = activityStamp(right) - activityStamp(left);
  if (recent !== 0) return recent;
  const started = left.startedAt - right.startedAt;
  return started !== 0 ? started : left.id.localeCompare(right.id);
}

/**
 * Canonical package read model shared by the strip and monitor adapters.
 * Ordering never guesses work progress: approval first, then recently active
 * children, then settled history; ties remain stable by start time and id.
 */
export function createSubagentActivitySnapshot(
  options: SubagentActivitySnapshotOptions,
): SubagentActivitySnapshot {
  const timeline: SubagentActivitySourceRecord[] = [];
  for (const record of options.records) {
    const index = timeline.findIndex((candidate) => compareActivityRecords(record, candidate) < 0);
    if (index === -1) timeline.push(record);
    else timeline.splice(index, 0, record);
  }
  return {
    ...(options.currentPersona === undefined || options.currentPersona.trim() === ""
      ? {}
      : { currentPersona: options.currentPersona }),
    active: timeline.filter(
      (record) => record.status === "running" || record.status === "needs-approval",
    ),
    timeline,
  };
}

function countLabel(count: number): string {
  return `${count} agent${count === 1 ? "" : "s"}`;
}

function header(count: number, width: number, currentPersona?: string): string {
  const persona =
    currentPersona === undefined || currentPersona.trim() === ""
      ? ""
      : `you · ${currentPersona} · `;
  return width < NARROW_WIDTH
    ? `${persona}${count} · alt+a open`
    : `${persona}subagents · ${countLabel(count)} active · alt+a details`;
}

export function collapse(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim();
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function statusColor(status: SubagentActivityStatus): SubagentActivityColor {
  switch (status) {
    case "needs-approval":
      return "syntaxType";
    case "done":
      return "success";
    case "failed":
      return "error";
    case "canceled":
      return "dim";
    default:
      return "accent";
  }
}

export function statusGlyph(status: SubagentActivityStatus): string {
  switch (status) {
    case "needs-approval":
      return "";
    case "done":
      return "";
    case "failed":
      return "";
    case "canceled":
      return "";
    default:
      return "";
  }
}

export function statusLabel(status: SubagentActivityStatus): string {
  return status === "needs-approval" ? "needs you" : status;
}

function activityRow(
  record: SubagentActivityRecord,
  now: number,
  fg: SubagentActivityForeground,
  width: number,
): string {
  const nameWidth = Math.max(4, Math.min(18, Math.floor(width * 0.32)));
  const color = statusColor(record.status);
  const prefix = `${fg(color, statusGlyph(record.status))} ${fg(color, truncateToWidth(record.name, nameWidth, "…"))} · `;
  const intent =
    collapse(record.latestActivity ?? record.tool ?? record.task) || "intent unavailable";
  const elapsed = width >= META_WIDTH ? ` · ${formatElapsed(now - record.startedAt)}` : "";
  return (
    clampLines(
      [`${prefix}${fg("dim", `${statusLabel(record.status)} · ${intent}${elapsed}`)}`],
      width,
    )[0] ?? ""
  );
}

/** True when raw terminal input invokes the shared subagent-details action. */
export function isSubagentActivityShortcut(data: string): boolean {
  return matchesKey(data, Key.alt("a"));
}

/** Keyboard drill-in is available exactly when the strip renders an activation region. */
export function canOpenSubagentActivity(snapshot: SubagentActivitySnapshot): boolean {
  return snapshot.active.length > 0;
}

export function renderSubagentActivityStrip(
  snapshot: SubagentActivitySnapshot,
  now: number,
  fg: SubagentActivityForeground,
  width: number,
): string[] {
  if (snapshot.active.length === 0) return [];
  const maxRows = width < NARROW_WIDTH ? NARROW_ROWS : WIDE_ROWS;
  const shown = snapshot.active.slice(0, maxRows);
  const lines = [fg("dim", header(snapshot.active.length, width, snapshot.currentPersona))];
  for (const record of shown) lines.push(activityRow(record, now, fg, width));
  const hidden = snapshot.active.length - shown.length;
  if (hidden > 0) lines.push(fg("dim", `  +${hidden} more · alt+a details`));
  return clampLines(lines, width);
}

export function createSubagentActivityStrip(options: SubagentActivityStripOptions): Component {
  const openIfVisible = (): void => {
    if (canOpenSubagentActivity(options.snapshot())) options.onOpen();
  };
  return {
    render: (width, context?: RenderContext): string[] => {
      const lines = renderSubagentActivityStrip(
        options.snapshot(),
        options.now(),
        options.fg,
        width,
      );
      if (lines.length > 0) {
        context?.publish({
          id: "subagent-activity-details",
          column: 0,
          row: 0,
          width: Math.max(1, width),
          height: lines.length,
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind === "activate") openIfVisible();
          },
        });
      }
      return lines;
    },
    handleInput: (data): void => {
      if (isSubagentActivityShortcut(data)) openIfVisible();
    },
    invalidate: (): void => {},
  };
}

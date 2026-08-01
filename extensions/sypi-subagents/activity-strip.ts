/** Persistent active-subagent strip shown beside the composer. */
import type { Component } from "@synthryn/sypi-tui";
import { clampLines, truncateToWidth } from "../../core/width.ts";
import { collapse, type AgentActivitySnapshot } from "../../core/subagents/index.ts";
import { type Fg, formatElapsed, statusColor, statusGlyph, statusLabel } from "./widget.ts";

const WIDE_ROWS = 3;
const NARROW_ROWS = 2;
const NARROW_WIDTH = 40;
const META_WIDTH = 56;

function countLabel(count: number): string {
  return `${count} agent${count === 1 ? "" : "s"}`;
}

function header(count: number, width: number): string {
  return width < NARROW_WIDTH
    ? `${count} · alt+a open`
    : `subagents · ${countLabel(count)} active · alt+a details`;
}

/** Stable intent row. Task comes before volatile status metadata so narrow
 * terminals retain why the agent exists instead of only its latest tool call. */
function activityRow(
  record: AgentActivitySnapshot["active"][number],
  now: number,
  fg: Fg,
  width: number,
): string {
  const nameWidth = Math.max(4, Math.min(18, Math.floor(width * 0.32)));
  const name = truncateToWidth(record.name, nameWidth, "…");
  const color = statusColor(record.status);
  const prefix = `${fg(color, statusGlyph(record.status))} ${fg(color, name)} · `;
  const task = collapse(record.task) || "intent unavailable";
  const meta =
    width >= META_WIDTH
      ? ` · ${statusLabel(record.status)} · ${formatElapsed(now - record.startedAt)}`
      : "";
  return clampLines([`${prefix}${fg("dim", task)}${fg("dim", meta)}`], width)[0] ?? "";
}

/** Width-aware strip, capped to a small fixed row budget. Empty activity owns
 * no composer space; the details board carries the explicit empty state. */
export function renderActivityStrip(
  snapshot: AgentActivitySnapshot,
  now: number,
  fg: Fg,
  width: number,
): string[] {
  if (snapshot.active.length === 0) return [];
  const maxRows = width < NARROW_WIDTH ? NARROW_ROWS : WIDE_ROWS;
  const shown = snapshot.active.slice(0, maxRows);
  const lines = [fg("dim", header(snapshot.active.length, width))];
  for (const record of shown) lines.push(activityRow(record, now, fg, width));
  const hidden = snapshot.active.length - shown.length;
  if (hidden > 0) lines.push(fg("dim", `  +${hidden} more · alt+a details`));
  return clampLines(lines, width);
}

export interface ActivityStripDeps {
  readonly snapshot: () => AgentActivitySnapshot;
  readonly now: () => number;
  readonly fg: Fg;
}

/** Component shell keeps manager snapshot access lazy, so every repaint reads
 * the same authoritative lifecycle state the details board opens from. */
export function createActivityStrip(deps: ActivityStripDeps): Component {
  return {
    render: (width): string[] => renderActivityStrip(deps.snapshot(), deps.now(), deps.fg, width),
    invalidate: (): void => {},
  };
}

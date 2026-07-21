/**
 * jardopi-subagents/widget — the belowEditor live-agent widget.
 *
 * One compact row per ACTIVE background agent (running / needs-approval), so a
 * glance at the prompt shows what every subagent is doing: the
 * footer pill rolls the count up, this widget expands it. Pure + an injected
 * `fg`, so it tests without a real Theme — the extension passes `theme.fg` and
 * width-clamps the result (core `clampLines`) before handing it to the TUI.
 *
 * Glyphs are Nerd Font (nf-fa PUA) — never emoji/dingbats — the same font the
 * statusline uses. Colours are maple theme tokens via `fg`, so the rows track
 * whatever theme is active instead of hardcoding hue.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { AgentRecord, AgentStatus } from "./manager.ts";

/** Paint one theme token onto text (real: `theme.fg`; test: a marker fn). */
export type Fg = (color: ThemeColor, text: string) => string;

/** Nerd Font (nf-fa) status glyph — PUA, renders in the font the statusline uses. */
const STATUS_GLYPH: Record<AgentStatus, string> = {
  running: "", // nf-fa-circle-o — in progress
  "needs-approval": "", // nf-fa-exclamation-triangle — needs you
  done: "", // nf-fa-check
  failed: "", // nf-fa-times
};

/** Status → maple theme token (peach for needs-you keeps it distinct from red failure). */
const STATUS_COLOR: Record<AgentStatus, ThemeColor> = {
  running: "accent", // maple blue
  "needs-approval": "syntaxType", // maple peach
  done: "success", // maple green
  failed: "error", // maple red
};

/** Short human status label. */
const STATUS_LABEL: Record<AgentStatus, string> = {
  running: "running",
  "needs-approval": "needs you",
  done: "done",
  failed: "failed",
};

/** nf-fa wrench (U+F0AD) — the tool-call throughput glyph next to elapsed. */
const TOOL_GLYPH = "";

/** Rows past this collapse into a `+N more` line so the widget stays short. */
const MAX_ROWS = 5;
/** Default finished-row linger: a finished agent stays in the widget this long
 *  after settling, then quiets (its output stays readable in the alt+a monitor
 *  regardless). Tunable per profile via `subagents.widget.finishedTtlS`. */
export const WIDGET_FINISHED_TTL_MS = 60_000;

/** Display tuning for finished rows (profile `subagents.widget`, L10): the
 *  linger TTL, and hold-until-cleared mode — finished rows stay visible until
 *  their record is cleared (op:merge / op:prune) instead of expiring. */
export interface WidgetOpts {
  finishedTtlMs?: number;
  holdFinished?: boolean;
}

/** Nerd Font status glyph for one agent status (shared with the drill-in). */
export function statusGlyph(status: AgentStatus): string {
  return STATUS_GLYPH[status];
}
/** Maple theme token for one agent status (shared with the drill-in). */
export function statusColor(status: AgentStatus): ThemeColor {
  return STATUS_COLOR[status];
}
/** Short human label for one agent status (shared with the drill-in). */
export function statusLabel(status: AgentStatus): string {
  return STATUS_LABEL[status];
}

function isActive(status: AgentStatus): boolean {
  return status === "running" || status === "needs-approval";
}

/** Whether any agent should keep the widget alive (drives the elapsed tick). */
export function hasActive(records: readonly AgentRecord[]): boolean {
  return records.some((r) => isActive(r.status));
}

/** A finished agent still inside its widget-linger window (or held open). */
function isRecentFinished(record: AgentRecord, now: number, opts?: WidgetOpts): boolean {
  if (isActive(record.status) || record.finishedAt === undefined) return false;
  if (opts?.holdFinished === true) return true; // held until merged/pruned
  return now - record.finishedAt < (opts?.finishedTtlMs ?? WIDGET_FINISHED_TTL_MS);
}

/** Whether a recently-finished agent should keep the widget ticking so its
 *  linger window expires on time even with nothing active. TTL-only by design:
 *  a HELD row freezes its elapsed and never expires, so it needs no tick —
 *  the caller re-renders it on record changes instead. */
export function hasRecentFinished(
  records: readonly AgentRecord[],
  now: number,
  finishedTtlMs: number = WIDGET_FINISHED_TTL_MS,
): boolean {
  return records.some((r) => isRecentFinished(r, now, { finishedTtlMs }));
}

/** Compact elapsed: `12s`, `3m 05s`, `1h 04m`. */
export function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${String(secs % 60).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${String(mins % 60).padStart(2, "0")}m`;
}

/**
 * One row per active agent (running / needs-approval) then per recently-finished
 * one (within its linger window), oldest-first, capped at MAX_ROWS with a
 * `+N more` overflow row. Empty array when nothing is active or recently done —
 * the widget then renders nothing. Lines are NOT width-clamped here; the caller
 * clamps (core `clampLines`) with the live terminal width, so real ANSI colours
 * measure as zero-width and never overflow.
 */
export function renderWidget(
  records: readonly AgentRecord[],
  now: number,
  fg: Fg,
  opts?: WidgetOpts,
): string[] {
  // Active first (running / needs-you), then recently-finished (done / failed)
  // so a completion stays visible for a moment instead of vanishing — its full
  // output is a keypress away in the alt+a monitor.
  const active = records.filter((r) => isActive(r.status));
  const finished = records.filter((r) => isRecentFinished(r, now, opts));
  const ordered = [...active, ...finished];
  if (ordered.length === 0) return [];
  const shown = ordered.slice(0, MAX_ROWS);
  const nameWidth = Math.max(...shown.map((r) => r.name.length));
  const rows = shown.map((r) => {
    const color = STATUS_COLOR[r.status];
    const glyph = fg(color, STATUS_GLYPH[r.status]);
    const name = fg(color, r.name.padEnd(nameWidth));
    // A finished agent freezes its run duration at settle; an active one counts up.
    const endMs = isActive(r.status) ? now : (r.finishedAt ?? now);
    // `running · 12s · 8⟨wrench⟩` — append the tool count once the child has made
    // one, so an idle-just-spawned row stays clean.
    const calls = r.toolCalls ?? 0;
    const tools = calls > 0 ? ` · ${calls}${TOOL_GLYPH}` : "";
    const meta = fg(
      "dim",
      `${STATUS_LABEL[r.status]} · ${formatElapsed(endMs - r.startedAt)}${tools}`,
    );
    const summary = r.summary === "" ? "" : fg("dim", `· ${r.summary}`);
    return `${glyph} ${name}  ${meta}  ${summary}`.trimEnd();
  });
  const overflow = ordered.length - shown.length;
  if (overflow > 0) rows.push(fg("dim", `  +${overflow} more`));
  return rows;
}

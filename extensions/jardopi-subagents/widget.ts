/**
 * jardopi-subagents/widget — the belowEditor live-agent widget.
 *
 * One compact row per ACTIVE background agent (running / needs-approval), so a
 * glance at the prompt shows what every subagent is doing: the
 * footer pill rolls the count up, this widget expands it. Pure + an injected
 * `fg`, so it tests without a real Theme — the extension passes `theme.fg` and
 * width-clamps the result (core `clampLines`) before handing it to the TUI.
 *
 * Status glyphs are Nerd Font (nf-fa PUA) — never emoji/dingbats — the same font
 * the statusline uses; a running row instead shows the shared Braille spinner so
 * it visibly turns while it ticks. Colours are maple theme tokens via `fg`, so
 * the rows track whatever theme is active instead of hardcoding hue.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { keyValue, type KeyValueRow, span, type StyledText } from "../../core/index.ts";
// Heavy tui component — type-only in the barrel (T-357); values deep-imported.
import { progressList, type ProgressRowInput, spinnerFrame } from "../../core/tui/progress.ts";
import type { AgentDef } from "./agentdefs.ts";
import type { AgentRecord, AgentStatus } from "./manager.ts";

/**
 * `progressList` is width-parametric, but the widget rows are single-line
 * surfaces the CALLER width-clamps (`clampLines` with the live terminal width).
 * Collapse stays disabled, so the primitive's output is width-invariant; a wide
 * nominal width keeps a value from wrapping before that real clamp. (The `/agents`
 * settings pane, by contrast, is rendered at its true frame width so long values
 * wrap — see `renderAgentSettings`.)
 */
const NOMINAL_WIDTH = 4_096;

/** Paint one theme token onto text (real: `theme.fg`; test: a marker fn). */
export type Fg = (color: ThemeColor, text: string) => string;

/** Where a roster agent's def is loaded from — the "prompt source" of the
 *  settings view: a repo built-in role, a user-added def, or a project override. */
export type AgentSource = "built-in" | "user" | "project";

/**
 * A def's settings pre-resolved against the live registries by the caller (the
 * model registry + tool registry live where `pi`/`ctx` are in scope), so the
 * renderers below stay pure. `renderAgentSettings` paints the four-line board
 * pane; `agentSettingsSummary` condenses the same facts to one monitor row.
 */
export interface AgentSettingsInput {
  /** Prompt-source scope of the def. */
  source: AgentSource;
  /** The effective tool allowlist for the active profile (`allowedToolsFor`). */
  tools: readonly string[];
  /** Declared tools absent from the live registry ∪ builtins; empty when the
   *  known set is unreadable (the existence check is then skipped, never guessed). */
  unknownTools: readonly string[];
  /** The def's `provider/model` ref (what it ASKS for), "" when it inherits the session model. */
  modelRef: string;
  /**
   * What the def will ACTUALLY run as, resolved against what's authed + any quota
   * cooldowns (same seam a real spawn uses): "" when it runs exactly as requested
   * (ready); a `provider/model` ref (with " · effort <x>" when a fallback decayed
   * the effort) when auth/quota degrade it to a different model; or
   * "no authed provider" when nothing in its chain is available.
   */
  effective: string;
}

/** Tool names shown in full before the remainder collapses to a `+N` tally. */
const SETTINGS_TOOL_NAMES = 6;
/** One space between the settings label column and its value (keyValue aligns the
 *  labels to their shared 6-column width — "source"/"effort" being the widest). */
const SETTINGS_GAP = 1;

/** A tool allowlist as one row: the first names, then `+N` for the rest. */
export function formatToolList(tools: readonly string[]): string {
  if (tools.length === 0) return "(none)";
  const shown = tools.slice(0, SETTINGS_TOOL_NAMES).join(", ");
  const extra = tools.length - SETTINGS_TOOL_NAMES;
  return extra > 0 ? `${shown} +${extra}` : shown;
}

/**
 * The `model` row's value, phrased so the reader knows what it will REALLY run
 * as: `(inherit)` with no ref; `<ref> · ready` when it runs exactly as requested;
 * `<ref> → <effective>` when auth/quota degrade it to a different model (or
 * `<ref> → no authed provider` when nothing is available). Never a bare status
 * word.
 */
function modelValue(input: AgentSettingsInput): string {
  if (input.modelRef === "") return "(inherit)";
  return input.effective === ""
    ? `${input.modelRef} · ready`
    : `${input.modelRef} → ${input.effective}`;
}

/**
 * The per-agent settings block for the `/agents` board detail pane — model,
 * tools, effort, prompt source — built on the shared `keyValue` pane so the
 * labels align to one column and long values (a big tools list, a `wants →
 * effective` model line) WRAP onto continuation lines within `width` instead of
 * being clipped. Rendered at the frame's true inner width by the board; the
 * default keeps back-compat callers single-line. Pure + an injected `fg`, so it
 * tests via a marker fn without a real Theme.
 */
export function renderAgentSettings(
  def: AgentDef,
  input: AgentSettingsInput,
  fg: Fg,
  width: number = NOMINAL_WIDTH,
): string[] {
  const tools =
    input.unknownTools.length === 0
      ? formatToolList(input.tools)
      : `${formatToolList(input.tools)} · unknown: ${input.unknownTools.join(", ")}`;
  const rows: KeyValueRow[] = [
    { label: span("dim", "model"), value: span("dim", modelValue(input)) },
    { label: span("dim", "tools"), value: span("dim", tools) },
    { label: span("dim", "effort"), value: span("dim", def.effort ?? "(default)") },
    { label: span("dim", "source"), value: span("dim", input.source) },
  ];
  return keyValue(rows, fg, { gap: SETTINGS_GAP })(width);
}

/**
 * The same settings condensed to one plain row for the live-monitor detail
 * panel (`model … · effort … · N tools · source`). Returns unpainted text; the
 * monitor wraps it in its own dim token.
 */
export function agentSettingsSummary(def: AgentDef, input: AgentSettingsInput): string {
  const model =
    input.modelRef === ""
      ? "model (inherit)"
      : input.effective === ""
        ? `model ${input.modelRef}`
        : `model ${input.modelRef} → ${input.effective}`;
  return [
    model,
    `effort ${def.effort ?? "default"}`,
    `${input.tools.length} tools`,
    input.source,
  ].join(" · ");
}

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
const TOOL_GLYPH = "";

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

/** How long each running-spinner frame holds; one frame per widget tick (~1s). */
const SPINNER_PERIOD_MS = 1_000;

/**
 * The widget row's leading glyph: a live spinner for a running agent (the shared
 * `spinnerFrame` ring, advanced by wall-clock so it turns while the widget
 * ticks), the static status glyph otherwise. Only the animated widget spins; the
 * transcript cards and the drill-in keep the steady `statusGlyph`.
 */
function rowGlyph(status: AgentStatus, now: number): string {
  return status === "running"
    ? spinnerFrame(Math.floor(now / SPINNER_PERIOD_MS))
    : STATUS_GLYPH[status];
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
  // Each row is a progress row: a coloured `glyph name` label (aligned to a
  // shared column by `progressList`), a dim status word, the elapsed cell, and
  // the summary as the trailing detail.
  const rows: ProgressRowInput[] = shown.map((r) => {
    const color = STATUS_COLOR[r.status];
    // A finished agent freezes its run duration at settle; an active one counts up.
    const endMs = isActive(r.status) ? now : (r.finishedAt ?? now);
    // `12s · 8⟨wrench⟩` — append the tool count once the child has made one, so
    // an idle-just-spawned row stays clean.
    const calls = r.toolCalls ?? 0;
    const tools = calls > 0 ? ` · ${calls}${TOOL_GLYPH}` : "";
    const label: StyledText = [span(color, rowGlyph(r.status, now)), " ", span(color, r.name)];
    const row: ProgressRowInput = {
      label,
      status: span("dim", STATUS_LABEL[r.status]),
      elapsed: span("dim", `${formatElapsed(endMs - r.startedAt)}${tools}`),
    };
    return r.summary === "" ? row : { ...row, detail: span("dim", `· ${r.summary}`) };
  });
  const lines = progressList(rows, fg)(NOMINAL_WIDTH);
  const overflow = ordered.length - shown.length;
  if (overflow > 0) lines.push(fg("dim", `  +${overflow} more`));
  return lines;
}

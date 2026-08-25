/**
 * sypi-subagents/widget — the belowEditor live-agent widget.
 *
 * One compact row per active background agent (running / needs-approval);
 * the footer pill rolls the count up, this widget expands it. Pure + an
 * injected `fg`, so it tests without a real Theme.
 */
import {
  keyValue,
  progressList,
  spinnerFrame,
  SUBAGENT_FINISHED_TTL_MS,
} from "@synthryn/sypi-coding-agent/extension-api";
import { span } from "@synthryn/sypi-coding-agent/extension-ui";
/** `progressList` is width-parametric, but widget rows are single-line
 *  surfaces the caller width-clamps; a wide nominal width keeps a value
 *  from wrapping before that real clamp. */
const NOMINAL_WIDTH = 4_096;
/** Tool names shown in full before the remainder collapses to a `+N` tally. */
const SETTINGS_TOOL_NAMES = 6;
/** One space between the settings label column and its value (keyValue aligns the
 *  labels to their shared 6-column width — "source"/"effort" being the widest). */
const SETTINGS_GAP = 1;
/** A tool allowlist as one row: the first names, then `+N` for the rest. */
export function formatToolList(tools) {
  if (tools.length === 0) return "(none)";
  const shown = tools.slice(0, SETTINGS_TOOL_NAMES).join(", ");
  const extra = tools.length - SETTINGS_TOOL_NAMES;
  return extra > 0 ? `${shown} +${extra}` : shown;
}
/** The `model` row's value: `(inherit)` with no ref; `<ref> · ready` when
 *  exact; `<ref> → <effective>` when auth/quota degrades it. */
function modelValue(input) {
  if (input.modelRef === "") return "(inherit)";
  return input.effective === ""
    ? `${input.modelRef} · ready`
    : `${input.modelRef} → ${input.effective}`;
}
/** The per-agent settings block for the `/agents` board detail pane — model,
 *  tools, effort, source — on the shared `keyValue` pane so long values wrap. */
export function renderAgentSettings(def, input, fg, width = NOMINAL_WIDTH) {
  const tools =
    input.unknownTools.length === 0
      ? formatToolList(input.tools)
      : `${formatToolList(input.tools)} · unknown: ${input.unknownTools.join(", ")}`;
  const rows = [
    { label: span("dim", "model"), value: span("dim", modelValue(input)) },
    { label: span("dim", "tools"), value: span("dim", tools) },
    { label: span("dim", "effort"), value: span("dim", def.effort ?? "(default)") },
    { label: span("dim", "source"), value: span("dim", input.source) },
  ];
  return keyValue(rows, fg, { gap: SETTINGS_GAP })(width);
}
/** The same settings condensed to one row (`model … · effort … · N tools ·
 *  source`). Returns unpainted text; the monitor wraps it in its own dim token. */
export function agentSettingsSummary(def, input) {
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
const STATUS_GLYPH = {
  running: "", // nf-fa-circle-o — in progress
  "needs-approval": "", // nf-fa-exclamation-triangle — needs you
  done: "", // nf-fa-check
  failed: "", // nf-fa-times
  canceled: "", // nf-fa-ban
};
/** Status → maple theme token (peach for needs-you keeps it distinct from red failure). */
const STATUS_COLOR = {
  running: "accent", // maple blue
  "needs-approval": "syntaxType", // maple peach
  done: "success", // maple green
  failed: "error", // maple red
  canceled: "dim", // canceled before completion
};
/** Short human status label. */
const STATUS_LABEL = {
  running: "running",
  "needs-approval": "needs you",
  done: "done",
  failed: "failed",
  canceled: "canceled",
};
/** nf-fa wrench (U+F0AD) — the tool-call throughput glyph next to elapsed. */
const TOOL_GLYPH = "";
/** Rows past this collapse into a `+N more` line so the widget stays short. */
const MAX_ROWS = 5;
/** How long each running-spinner frame holds; one frame per widget tick (~1s). */
const SPINNER_PERIOD_MS = 1_000;
/** The widget row's leading glyph: a live spinner for a running agent
 *  (advanced by wall-clock), the static status glyph otherwise. */
function rowGlyph(status, now) {
  return status === "running"
    ? spinnerFrame(Math.floor(now / SPINNER_PERIOD_MS))
    : STATUS_GLYPH[status];
}
/** Nerd Font status glyph for one agent status (shared with the drill-in). */
export function statusGlyph(status) {
  return STATUS_GLYPH[status];
}
/** Maple theme token for one agent status (shared with the drill-in). */
export function statusColor(status) {
  return STATUS_COLOR[status];
}
function isActive(status) {
  return status === "running" || status === "needs-approval";
}
/** Whether any agent should keep the widget alive (drives the elapsed tick). */
export function hasActive(records) {
  return records.some((r) => isActive(r.status));
}
/** A finished agent still inside its widget-linger window (or held open). */
function isRecentFinished(record, now, opts) {
  if (isActive(record.status) || record.finishedAt === undefined) return false;
  if (opts?.holdFinished === true) return true; // held until merged/pruned
  return now - record.finishedAt < (opts?.finishedTtlMs ?? SUBAGENT_FINISHED_TTL_MS);
}
/** Whether a recently-finished agent should keep the widget ticking so its
 *  linger window expires on time. TTL-only: a held row never expires, so it
 *  needs no tick — the caller re-renders it on record changes instead. */
export function hasRecentFinished(records, now, finishedTtlMs = SUBAGENT_FINISHED_TTL_MS) {
  return records.some((r) => isRecentFinished(r, now, { finishedTtlMs }));
}
/** Compact elapsed: `12s`, `3m 05s`, `1h 04m`. */
export function formatElapsed(ms) {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${String(secs % 60).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${String(mins % 60).padStart(2, "0")}m`;
}
/** One row per active agent then per recently-finished one, capped at
 *  MAX_ROWS with a `+N more` overflow row. */
export function renderWidget(records, now, fg, opts) {
  // Active first, then recently-finished, so a completion stays visible for
  // a moment instead of vanishing.
  const active = records.filter((r) => isActive(r.status));
  const finished = records.filter((r) => isRecentFinished(r, now, opts));
  const ordered = [...active, ...finished];
  if (ordered.length === 0) return [];
  const shown = ordered.slice(0, MAX_ROWS);
  const rows = shown.map((r) => {
    const color = STATUS_COLOR[r.status];
    // A finished agent freezes its run duration at settle; an active one counts up.
    const endMs = isActive(r.status) ? now : (r.finishedAt ?? now);
    const calls = r.toolCalls ?? 0;
    const tools = calls > 0 ? ` · ${calls}${TOOL_GLYPH}` : "";
    const label = [span(color, rowGlyph(r.status, now)), " ", span(color, r.name)];
    const row = {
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

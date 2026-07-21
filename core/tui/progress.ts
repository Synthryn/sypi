/**
 * jardopi-core/tui/progress — status rows + a spinner convention (T-338).
 *
 * `progressRow` renders one `label   status · elapsed   detail` line — the
 * subagents-widget and tasks-board shape: a label, a status word, an optional
 * elapsed cell, and an optional trailing detail. `progressList` stacks many with
 * their labels aligned to a shared column and a named empty state when nothing
 * is running (doctrine §2). Elapsed and status arrive pre-styled, so a caller
 * colours "running" amber or "done" green through its own theme.
 *
 * `spinnerFrame` is the small shared spinner convention: a fixed frame ring the
 * caller advances by a tick (usually a render counter). Frames are Braille cells
 * (width 1, font-independent) — a widget that wants animation reads one frame
 * per render instead of each surface inventing its own.
 *
 * Narrow behavior is defined: below `collapseBelow` a row stacks its label over
 * an indented status line; otherwise the single line truncates at the boundary.
 * Down to 20 columns nothing overflows.
 */
import type { Fg } from "../card.ts";
import type { LineBuilder } from "./layout.ts";
import type { StyledText } from "./span.ts";
import { renderSpans, styledWidth } from "./span.ts";

/** Spinner frame ring — Braille cells, width 1, no font dependency. */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** The spinner glyph for `tick`, cycling the ring (negative ticks wrap too). */
export function spinnerFrame(tick: number): string {
  const n = SPINNER_FRAMES.length;
  const i = ((Math.trunc(tick) % n) + n) % n;
  return SPINNER_FRAMES[i] ?? SPINNER_FRAMES[0];
}

/** One progress row: a label, a status word, an optional elapsed cell + detail. */
export interface ProgressRowInput {
  readonly label: StyledText;
  readonly status: StyledText;
  /** Compact elapsed cell (`12s`, `3m 05s`), appended after the status. */
  readonly elapsed?: StyledText;
  /** Trailing summary detail, appended after two spaces. */
  readonly detail?: StyledText;
}

export interface ProgressOptions {
  /** Below this width a row stacks label-over-status at full width. */
  readonly collapseBelow?: number;
  /** Line shown when a list has no rows — name the surface and next action. */
  readonly empty?: StyledText;
}

/** Build the metadata half: `status · elapsed  detail`, each piece optional. */
function metaLine(input: ProgressRowInput, fg: Fg): string {
  const parts: StyledText[] = [input.status];
  if (input.elapsed !== undefined) parts.push(" · ", input.elapsed);
  let out = renderSpans(parts, fg);
  if (input.detail !== undefined) out += `  ${renderSpans(input.detail, fg)}`;
  return out;
}

/** Render one row's lines, its label padded to `labelCol` columns. */
function rowLines(
  input: ProgressRowInput,
  labelCol: number,
  width: number,
  collapseBelow: number,
  fg: Fg,
): string[] {
  const meta = metaLine(input, fg);
  if (collapseBelow > 0 && width < collapseBelow) {
    return [renderSpans(input.label, fg), `  ${meta}`];
  }
  const label = renderSpans(input.label, fg);
  const pad = " ".repeat(Math.max(0, labelCol - styledWidth(input.label)));
  return [`${label}${pad}  ${meta}`];
}

/** A single status row (label sized to itself). */
export function progressRow(
  input: ProgressRowInput,
  fg: Fg,
  options: ProgressOptions = {},
): LineBuilder {
  const collapseBelow = options.collapseBelow ?? 0;
  return (width) => rowLines(input, styledWidth(input.label), width, collapseBelow, fg);
}

/**
 * A list of status rows with labels aligned to a shared column (auto-sized to
 * the widest label). Renders the named empty state when there are no rows.
 */
export function progressList(
  rows: readonly ProgressRowInput[],
  fg: Fg,
  options: ProgressOptions = {},
): LineBuilder {
  const collapseBelow = options.collapseBelow ?? 0;
  return (width) => {
    if (rows.length === 0) return [renderSpans(options.empty ?? "no active items", fg)];
    const labelCol = Math.max(1, ...rows.map((row) => styledWidth(row.label)));
    return rows.flatMap((row) => rowLines(row, labelCol, width, collapseBelow, fg));
  };
}

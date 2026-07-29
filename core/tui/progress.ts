import type { Fg } from "../card.ts";
import { fitLine, type LineBuilder } from "./layout.ts";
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

/** A compact elapsed cell: `12s`, `3m 05s`, `1h 01m`. Negatives clamp to `0s`. */
export function compactElapsed(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export interface ProgressRowInput {
  readonly label: StyledText;
  readonly status: StyledText;
  /** Compact elapsed cell (`12s`, `3m 05s`), appended after the status. */
  readonly elapsed?: StyledText;
  readonly detail?: StyledText;
}

export interface ProgressOptions {
  /** Below this width a row stacks label-over-status at full width. */
  readonly collapseBelow?: number;
  /** Line shown when a list has no rows — name the surface and next action. */
  readonly empty?: StyledText;
}

function metaLine(input: ProgressRowInput, fg: Fg): string {
  const parts: StyledText[] = [input.status];
  if (input.elapsed !== undefined) parts.push(" · ", input.elapsed);
  let out = renderSpans(parts, fg);
  if (input.detail !== undefined) out += `  ${renderSpans(input.detail, fg)}`;
  return out;
}

function rowLines(
  input: ProgressRowInput,
  labelCol: number,
  width: number,
  collapseBelow: number,
  fg: Fg,
): string[] {
  const meta = metaLine(input, fg);
  if (collapseBelow > 0 && width < collapseBelow) {
    return [fitLine(renderSpans(input.label, fg), width), fitLine(`  ${meta}`, width)];
  }
  const label = renderSpans(input.label, fg);
  const pad = " ".repeat(Math.max(0, labelCol - styledWidth(input.label)));
  return [fitLine(`${label}${pad}  ${meta}`, width)];
}

export function progressRow(
  input: ProgressRowInput,
  fg: Fg,
  options: ProgressOptions = {},
): LineBuilder {
  const collapseBelow = options.collapseBelow ?? 0;
  return (width) => rowLines(input, styledWidth(input.label), width, collapseBelow, fg);
}

/** Render several progress rows sharing one label column: the column is sized
 *  to the widest label across all rows so every status/detail cell aligns. */
export function progressList(
  rows: readonly ProgressRowInput[],
  fg: Fg,
  options: ProgressOptions = {},
): LineBuilder {
  const collapseBelow = options.collapseBelow ?? 0;
  return (width) => {
    if (rows.length === 0) {
      return [fitLine(renderSpans(options.empty ?? "no active items", fg), width)];
    }
    const labelCol = Math.max(1, ...rows.map((row) => styledWidth(row.label)));
    return rows.flatMap((row) => rowLines(row, labelCol, width, collapseBelow, fg));
  };
}

import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { LineBuilder } from "./component.ts";
import type { Foreground, StyledText } from "./span.ts";
import { renderStyledText, styledWidth } from "./span.ts";

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Spinner glyph for a frame index, including negative indices. */
export function spinnerFrame(tick: number): string {
  const index =
    ((Math.trunc(tick) % SPINNER_FRAMES.length) + SPINNER_FRAMES.length) % SPINNER_FRAMES.length;
  return SPINNER_FRAMES[index] ?? SPINNER_FRAMES[0];
}

/** Format elapsed milliseconds as a compact status cell. */
export function compactElapsed(milliseconds: number): string {
  const seconds = Math.max(
    0,
    Math.floor((Number.isFinite(milliseconds) ? milliseconds : 0) / 1_000),
  );
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export interface ProgressRowInput {
  readonly label: StyledText;
  readonly status: StyledText;
  readonly elapsed?: StyledText;
  readonly detail?: StyledText;
}

export interface ProgressOptions {
  readonly collapseBelow?: number;
  readonly empty?: StyledText;
}

function fit(line: string, width: number): string {
  if (width <= 0) return "";
  return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

function metaLine(input: ProgressRowInput, fg: Foreground): string {
  const parts: StyledText[] = [input.status];
  if (input.elapsed !== undefined) parts.push(" · ", input.elapsed);
  let output = renderStyledText(parts, { fg, bg: (_role, text) => text });
  if (input.detail !== undefined)
    output += `  ${renderStyledText(input.detail, { fg, bg: (_role, text) => text })}`;
  return output;
}

function linesFor(
  input: ProgressRowInput,
  labelColumn: number,
  width: number,
  collapseBelow: number,
  fg: Foreground,
): string[] {
  const meta = metaLine(input, fg);
  if (collapseBelow > 0 && width < collapseBelow) {
    return [
      fit(renderStyledText(input.label, { fg, bg: (_role, text) => text }), width),
      fit(`  ${meta}`, width),
    ];
  }
  const label = renderStyledText(input.label, { fg, bg: (_role, text) => text });
  const pad = " ".repeat(Math.max(0, labelColumn - styledWidth(input.label)));
  return [fit(`${label}${pad}  ${meta}`, width)];
}

/** Render one progress row using its label as the status-column boundary. */
export function progressRow(
  input: ProgressRowInput,
  fg: Foreground,
  options: ProgressOptions = {},
): LineBuilder {
  const collapseBelow = options.collapseBelow ?? 0;
  return (width) => linesFor(input, styledWidth(input.label), width, collapseBelow, fg);
}

/** Render compact aligned progress rows without leaking host TUI policy. */
export function progressList(
  rows: readonly ProgressRowInput[],
  fg: Foreground,
  options: ProgressOptions = {},
): LineBuilder {
  const collapseBelow = options.collapseBelow ?? 0;
  return (width: number): string[] => {
    if (rows.length === 0)
      return [
        fit(
          renderStyledText(options.empty ?? "no active items", { fg, bg: (_role, text) => text }),
          width,
        ),
      ];
    const labelColumn = Math.max(1, ...rows.map((row) => styledWidth(row.label)));
    return rows.flatMap((row) => linesFor(row, labelColumn, width, collapseBelow, fg));
  };
}

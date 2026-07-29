/**
 * sypi-core/tui/keyvalue — a label/value pane with wrapping values. A left
 * label column pads to a shared width; values word-wrap span-aware beneath.
 * Below a legible floor (or `collapseBelow`) the pane stacks label-over-value.
 */
import type { Fg } from "../card.ts";
import type { Align, LineBuilder } from "./layout.ts";
import { fitLine } from "./layout.ts";
import type { StyledText } from "./span.ts";
import { renderSpans, styledWidth } from "./span.ts";
import { wrapStyled } from "./wrap.ts";

/** One label/value pair; the value may wrap across several lines. */
export interface KeyValueRow {
  readonly label: StyledText;
  readonly value: StyledText;
}

export interface KeyValueOptions {
  /** Spaces between the label column and the value (default 2). */
  readonly gap?: number;
  /** Label alignment within its column (default "left"). */
  readonly labelAlign?: Align;
  /** Below this width the pane stacks label-over-value at full width. */
  readonly collapseBelow?: number;
  /** Line shown when there are no rows — name the surface, not a blank pane. */
  readonly empty?: StyledText;
}

/** Below this many value columns the pane stacks rather than squeeze the value. */
const MIN_VALUE_COL = 8;

function padLabel(label: StyledText, col: number, align: Align, fg: Fg): string {
  const painted = renderSpans(label, fg);
  const slack = Math.max(0, col - styledWidth(label));
  if (align === "right") return " ".repeat(slack) + painted;
  if (align === "center") return " ".repeat(Math.floor(slack / 2)) + painted;
  return painted + " ".repeat(slack);
}

/**
 * A label/value pane. Labels align to a shared column; values wrap within
 * the leftover width, stacking label-over-value below a legible floor.
 */
export function keyValue(
  rows: readonly KeyValueRow[],
  fg: Fg,
  options: KeyValueOptions = {},
): LineBuilder {
  const gap = Math.max(0, options.gap ?? 2);
  const align = options.labelAlign ?? "left";
  const collapseBelow = options.collapseBelow ?? 0;
  return (width) => {
    if (rows.length === 0) return [fitLine(renderSpans(options.empty ?? "no fields", fg), width)];
    const labelCol = Math.max(1, ...rows.map((row) => styledWidth(row.label)));
    const valueCol = width - labelCol - gap;
    if (width < collapseBelow || valueCol < MIN_VALUE_COL) {
      const out: string[] = [];
      for (const row of rows) {
        out.push(fitLine(renderSpans(row.label, fg), width));
        for (const vl of wrapStyled(row.value, Math.max(1, width - 2), fg)) out.push(`  ${vl}`);
      }
      return out;
    }
    const out: string[] = [];
    const hang = " ".repeat(labelCol + gap);
    for (const row of rows) {
      const label = padLabel(row.label, labelCol, align, fg);
      const wrapped = wrapStyled(row.value, valueCol, fg);
      wrapped.forEach((vl, i) =>
        out.push(i === 0 ? `${label}${" ".repeat(gap)}${vl}` : `${hang}${vl}`),
      );
    }
    return out;
  };
}

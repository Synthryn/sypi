/**
 * jardopi-core/tui/keyvalue — a label/value pane with wrapping values (T-338).
 *
 * The agents-settings / doctor-probe / mysql `describeCall` shape: a left label
 * column padded so every value starts at the same column, and a value that
 * word-wraps within the remaining width, continuation lines hanging under the
 * value column. Wrapping is span-aware — the value's styled runs are split at
 * word boundaries and each fragment repainted with its own role, so a colour is
 * never carried across a wrap nor cut mid-escape.
 *
 * Narrow behavior is defined: when the value column would fall below a legible
 * floor (or a caller sets `collapseBelow`), the pane stacks — label on its own
 * line, the value wrapped at full width beneath it — instead of squeezing the
 * value into two or three columns. Down to 20 columns nothing overflows.
 */
import type { Fg } from "../card.ts";
import type { Align, LineBuilder } from "./layout.ts";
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

/** Render a label padded to `col` columns with the given alignment. */
function padLabel(label: StyledText, col: number, align: Align, fg: Fg): string {
  const painted = renderSpans(label, fg);
  const slack = Math.max(0, col - styledWidth(label));
  if (align === "right") return " ".repeat(slack) + painted;
  if (align === "center") return " ".repeat(Math.floor(slack / 2)) + painted;
  return painted + " ".repeat(slack);
}

/**
 * A label/value pane. Labels align to a shared column (auto-sized to the widest
 * label); values wrap within the leftover width with continuation lines hanging
 * under the value column. Stacks label-over-value below `collapseBelow` or when
 * the value column would fall under a legible floor.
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
    if (rows.length === 0) return [renderSpans(options.empty ?? "no fields", fg)];
    const labelCol = Math.max(1, ...rows.map((row) => styledWidth(row.label)));
    const valueCol = width - labelCol - gap;
    if (width < collapseBelow || valueCol < MIN_VALUE_COL) {
      const out: string[] = [];
      for (const row of rows) {
        out.push(renderSpans(row.label, fg));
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

/**
 * jardopi-core/tui/table — aligned columns + dotted-leader rows (T-338).
 *
 * A `table` distributes a viewport across columns — fixed cells, "grow" cells,
 * or (the default) auto-sized to their content — draws a header row, and stacks
 * the body beneath it, every row sharing one width distribution so the columns
 * line up. It composes over `hstack`, so cells truncate inside their column and
 * a declared `collapseBelow` degrades the whole table to per-row `header value`
 * pairs at full width rather than overflowing.
 *
 * `dottedLeaders` is the context-legend variant — `label ···· value` with the
 * value flush right and a dotted leader filling the gap (the `/tokens` legend
 * shape), the same right-aligned reading order without the column machinery.
 *
 * Both define behavior down to 20 columns: labels truncate with an ellipsis,
 * widths floor at one, nothing garbles, and an empty input renders its named
 * empty-state line (doctrine §2) rather than a blank pane.
 */
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import type { Align, Column, LineBuilder } from "./layout.ts";
import { hstack } from "./layout.ts";
import type { StyledText } from "./span.ts";
import { renderSpans, styledWidth } from "./span.ts";

/** One table column: a styled header, alignment, and an optional fixed/grow width. */
export interface TableColumn {
  readonly header: StyledText;
  readonly align?: Align;
  /** Fixed column width, "grow" to share the leftover, or omitted to auto-size to content. */
  readonly size?: number | "grow";
}

export interface TableSpec {
  readonly columns: readonly TableColumn[];
  /** Row-major cells; a short row's missing cells render blank. */
  readonly rows: readonly (readonly StyledText[])[];
  /** Spaces between neighbouring columns (default 1). */
  readonly gap?: number;
  /** Below this width the table degrades to per-row `header value` pairs. */
  readonly collapseBelow?: number;
  /** Line shown when there are no rows — name the surface and the next action. */
  readonly empty?: StyledText;
}

/**
 * Build an aligned table. Columns without an explicit `size` are auto-sized to
 * the widest of their header and cells; every row reuses the one column-size
 * spec so `hstack` distributes width identically and the columns align. Below
 * `collapseBelow` each row stacks as `header value` pairs at full width.
 */
export function table(spec: TableSpec, fg: Fg): LineBuilder {
  const cols = spec.columns;
  const gap = spec.gap ?? 1;
  const collapseBelow = spec.collapseBelow ?? 0;
  const sizes = cols.map((column, i): number | "grow" => {
    if (column.size !== undefined) return column.size;
    const cells = spec.rows.map((row) => styledWidth(row[i] ?? ""));
    return Math.max(styledWidth(column.header), ...cells, 1);
  });
  const rowBuilder = (cells: readonly StyledText[]): LineBuilder => {
    const columns = cols.map(
      (column, i): Column => ({
        child: () => [renderSpans(cells[i] ?? "", fg)],
        size: sizes[i] ?? 1,
        ...(column.align !== undefined ? { align: column.align } : {}),
      }),
    );
    return hstack(columns, { gap });
  };
  return (width) => {
    if (spec.rows.length === 0) return [renderSpans(spec.empty ?? "no rows", fg)];
    if (collapseBelow > 0 && width < collapseBelow) {
      const out: string[] = [];
      spec.rows.forEach((row, ri) => {
        if (ri > 0) out.push("");
        cols.forEach((column, i) => out.push(renderSpans([column.header, " ", row[i] ?? ""], fg)));
      });
      return out;
    }
    const header = rowBuilder(cols.map((column) => column.header))(width);
    const body = spec.rows.flatMap((row) => rowBuilder(row)(width));
    return [...header, ...body];
  };
}

/** One dotted-leader row: a label, its value, and an optional indent depth. */
export interface LeaderRow {
  readonly label: StyledText;
  readonly value: StyledText;
  /** Nesting depth — indents the label by `indent` spaces per level (default 0). */
  readonly depth?: number;
}

export interface LeaderOptions {
  /** Fill glyph between label and value (default "."). */
  readonly leader?: string;
  /** Spaces of indent per depth level (default 2). */
  readonly indent?: number;
  /** Line shown when there are no rows. */
  readonly empty?: StyledText;
}

/**
 * Render `label ···· value` rows with the value flush right and a dotted leader
 * filling the gap. The value is kept whole (truncated only if it alone exceeds
 * the width); the label yields first, truncating with an ellipsis so at least
 * one leader glyph always separates the two. The context legend's reading order,
 * without a column layout.
 */
export function dottedLeaders(
  rows: readonly LeaderRow[],
  fg: Fg,
  options: LeaderOptions = {},
): LineBuilder {
  const leader = options.leader ?? ".";
  const indent = Math.max(0, options.indent ?? 2);
  return (width) => {
    if (rows.length === 0) return [renderSpans(options.empty ?? "no rows", fg)];
    return rows.map((row) => {
      let value = renderSpans(row.value, fg);
      if (visibleWidth(value) > width) value = truncateToWidth(value, width, "…");
      const vw = visibleWidth(value);
      const labelBudget = Math.max(0, width - vw - 3);
      const indented =
        " ".repeat(indent * Math.max(0, row.depth ?? 0)) + renderSpans(row.label, fg);
      const label =
        visibleWidth(indented) > labelBudget
          ? truncateToWidth(indented, labelBudget, "…")
          : indented;
      const dots = Math.max(1, width - visibleWidth(label) - vw - 2);
      return `${label} ${leader.repeat(dots)} ${value}`;
    });
  };
}

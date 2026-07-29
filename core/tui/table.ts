import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import type { Align, Column, LineBuilder } from "./layout.ts";
import { fitLine, hstack } from "./layout.ts";
import type { StyledText } from "./span.ts";
import { renderSpans, styledWidth } from "./span.ts";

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
 * Build an aligned table. Columns without an explicit `size` auto-size to
 * the widest header/cell. Below `collapseBelow` each row stacks as `header value` pairs.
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
    if (spec.rows.length === 0) return [fitLine(renderSpans(spec.empty ?? "no rows", fg), width)];
    if (collapseBelow > 0 && width < collapseBelow) {
      const out: string[] = [];
      spec.rows.forEach((row, ri) => {
        if (ri > 0) out.push("");
        cols.forEach((column, i) =>
          out.push(fitLine(renderSpans([column.header, " ", row[i] ?? ""], fg), width)),
        );
      });
      return out;
    }
    const header = rowBuilder(cols.map((column) => column.header))(width);
    const body = spec.rows.flatMap((row) => rowBuilder(row)(width));
    return [...header, ...body];
  };
}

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
 * Render `label ···· value` rows, value flush right. The value is kept
 * whole; the label yields first, truncating so a leader glyph always separates the two.
 */
export function dottedLeaders(
  rows: readonly LeaderRow[],
  fg: Fg,
  options: LeaderOptions = {},
): LineBuilder {
  const leader = options.leader ?? ".";
  const indent = Math.max(0, options.indent ?? 2);
  return (width) => {
    if (rows.length === 0) return [fitLine(renderSpans(options.empty ?? "no rows", fg), width)];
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

import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { Align, Column, LineBuilder } from "./layout.ts";
import { fitLine, hstack } from "./layout.ts";
import type { Foreground, LegacyStyledText } from "./span.ts";
import { legacyStyledWidth, renderLegacyStyledText } from "./span.ts";

export interface TableColumn {
  readonly header: LegacyStyledText;
  readonly align?: Align;
  readonly size?: number | "grow";
}

export interface TableSpec {
  readonly columns: readonly TableColumn[];
  readonly rows: readonly (readonly LegacyStyledText[])[];
  readonly gap?: number;
  readonly collapseBelow?: number;
  readonly empty?: LegacyStyledText;
}

/** Build an aligned table that collapses into labelled rows below its width floor. */
export function table(spec: TableSpec, fg: Foreground): LineBuilder {
  const columns = spec.columns;
  const gap = spec.gap ?? 1;
  const collapseBelow = spec.collapseBelow ?? 0;
  const sizes = columns.map((column, index): number | "grow" => {
    if (column.size !== undefined) return column.size;
    const cells = spec.rows.map((row) => legacyStyledWidth(row[index] ?? ""));
    return Math.max(legacyStyledWidth(column.header), ...cells, 1);
  });
  const rowBuilder = (cells: readonly LegacyStyledText[]): LineBuilder => {
    const rowColumns = columns.map(
      (column, index): Column => ({
        child: () => [renderLegacyStyledText(cells[index] ?? "", fg)],
        size: sizes[index] ?? 1,
        ...(column.align === undefined ? {} : { align: column.align }),
      }),
    );
    return hstack(rowColumns, { gap });
  };
  return (width) => {
    if (spec.rows.length === 0) {
      return [fitLine(renderLegacyStyledText(spec.empty ?? "no rows", fg), width)];
    }
    if (collapseBelow > 0 && width < collapseBelow) {
      const lines: string[] = [];
      spec.rows.forEach((row, rowIndex) => {
        if (rowIndex > 0) lines.push("");
        columns.forEach((column, columnIndex) => {
          lines.push(
            fitLine(
              renderLegacyStyledText([column.header, " ", row[columnIndex] ?? ""], fg),
              width,
            ),
          );
        });
      });
      return lines;
    }
    const header = rowBuilder(columns.map((column) => column.header))(width);
    const body = spec.rows.flatMap((row) => rowBuilder(row)(width));
    return [...header, ...body];
  };
}

export interface LeaderRow {
  readonly label: LegacyStyledText;
  readonly value: LegacyStyledText;
  readonly depth?: number;
}

export interface LeaderOptions {
  readonly leader?: string;
  readonly indent?: number;
  readonly empty?: LegacyStyledText;
}

/** Render value-aligned rows whose labels yield before the leader and value. */
export function dottedLeaders(
  rows: readonly LeaderRow[],
  fg: Foreground,
  options: LeaderOptions = {},
): LineBuilder {
  const leader = options.leader ?? ".";
  const indent = Math.max(0, options.indent ?? 2);
  return (width) => {
    if (rows.length === 0) {
      return [fitLine(renderLegacyStyledText(options.empty ?? "no rows", fg), width)];
    }
    return rows.map((row) => {
      let value = renderLegacyStyledText(row.value, fg);
      if (visibleWidth(value) > width) value = truncateToWidth(value, width, "…");
      const valueWidth = visibleWidth(value);
      const labelBudget = Math.max(0, width - valueWidth - 3);
      const indented =
        " ".repeat(indent * Math.max(0, row.depth ?? 0)) + renderLegacyStyledText(row.label, fg);
      const label =
        visibleWidth(indented) > labelBudget
          ? truncateToWidth(indented, labelBudget, "…")
          : indented;
      const leaders = Math.max(1, width - visibleWidth(label) - valueWidth - 2);
      return `${label} ${leader.repeat(leaders)} ${value}`;
    });
  };
}

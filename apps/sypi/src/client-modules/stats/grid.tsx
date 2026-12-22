import type { ReactElement } from "react";

export interface GridColumn {
  readonly title: string;
  /** Cells wide; the column without one takes what is left of `width`. */
  readonly width?: number;
  readonly right?: boolean;
}

const GAP = "  ";

const clip = (text: string, size: number): string =>
  text.length <= size ? text : `${text.slice(0, Math.max(0, size - 1))}…`;

function gridLine(columns: readonly GridColumn[], cells: readonly string[], width: number): string {
  const fixed = columns.reduce((sum, column) => sum + (column.width ?? 0), 0);
  const rest = Math.max(1, width - fixed - GAP.length * (columns.length - 1));
  return columns
    .map((column, at) => {
      const size = column.width ?? rest;
      const text = clip(cells[at] ?? "", size);
      return column.right === true ? text.padStart(size) : text.padEnd(size);
    })
    .join(GAP)
    .trimEnd();
}

export function Grid({
  columns,
  rows,
  width,
  empty,
}: {
  readonly columns: readonly GridColumn[];
  readonly rows: readonly (readonly string[])[];
  readonly width: number;
  readonly empty: string;
}): ReactElement {
  return (
    <div className="flex flex-col">
      <span className="text-subtle">
        {gridLine(
          columns,
          columns.map((column) => column.title),
          width,
        )}
      </span>
      {rows.length === 0 && <span className="text-subtle">{empty}</span>}
      {rows.map((row, at) => (
        <span key={`${at}:${row[0] ?? ""}`} className="text-ink">
          {gridLine(columns, row, width)}
        </span>
      ))}
    </div>
  );
}

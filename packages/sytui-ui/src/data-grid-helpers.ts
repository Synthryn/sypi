import type { DataGridCell, DataGridColumn, DataGridProps, DataGridRow } from "./data-grid.ts";
import { tableCell } from "./component-utils.ts";

const MAX_DATA_GRID_SORT_ROWS = 100_000;
const MAX_DATA_GRID_COLUMN_WIDTH = 512;
const MAX_DATA_GRID_FILTER_LENGTH = 4_096;
const MAX_DATA_GRID_COMPARE_LENGTH = 4_096;
export const MAX_DATA_GRID_COLUMNS = 256;

export function boundedSortDirection(
  value: DataGridProps["sortDirection"],
): "ascending" | "descending" | undefined {
  switch (value) {
    case "ascending":
    case "asc":
      return "ascending";
    case "descending":
    case "desc":
      return "descending";
    case undefined:
      return undefined;
  }
}

export function sortDataGridRows(
  rows: readonly DataGridRow[],
  columns: readonly DataGridColumn[],
  sortColumnId: string | undefined,
  direction: "ascending" | "descending" | undefined,
): readonly DataGridRow[] {
  if (sortColumnId === undefined || direction === undefined) return rows;
  const columnIndex = columns.findIndex(
    (column) => column.id === sortColumnId && column.sortable !== false,
  );
  if (columnIndex < 0 || rows.length < 2) return rows;

  const boundedRows = rows.slice(0, MAX_DATA_GRID_SORT_ROWS);
  const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
  const indexedRows = boundedRows.map((row, index) => ({ row, index }));
  indexedRows.sort((left, right) => {
    const compared = compareDataGridCells(
      left.row.cells[columnIndex],
      right.row.cells[columnIndex],
      collator,
    );
    if (compared !== 0) {
      const hasEmptyCell =
        dataGridCellIsEmpty(left.row.cells[columnIndex]) ||
        dataGridCellIsEmpty(right.row.cells[columnIndex]);
      return hasEmptyCell || direction === "ascending" ? compared : -compared;
    }
    return left.index - right.index;
  });
  const sortedRows = indexedRows.map(({ row }) => row);
  return rows.length === boundedRows.length
    ? sortedRows
    : [...sortedRows, ...rows.slice(boundedRows.length)];
}

function compareDataGridCells(
  left: DataGridCell,
  right: DataGridCell,
  collator: Intl.Collator,
): number {
  const leftText = tableCell(left).slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
  const rightText = tableCell(right).slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
  const leftEmpty = dataGridCellIsEmpty(left);
  const rightEmpty = dataGridCellIsEmpty(right);
  if (leftEmpty || rightEmpty) {
    if (leftEmpty && rightEmpty) return 0;
    return leftEmpty ? 1 : -1;
  }
  if (typeof left === "number" && typeof right === "number") {
    if (Number.isFinite(left) && Number.isFinite(right)) {
      if (left === right) return 0;
      return left < right ? -1 : 1;
    }
  }
  if (typeof left === "bigint" && typeof right === "bigint") {
    if (left === right) return 0;
    return left < right ? -1 : 1;
  }
  return collator.compare(leftText, rightText);
}

function dataGridCellIsEmpty(value: DataGridCell): boolean {
  return value === undefined || tableCell(value).length === 0;
}

export function boundedColumnWidth(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value)) return undefined;
  return Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, value));
}

export function boundedDataGridOffset(value: number): number {
  if (!Number.isSafeInteger(value)) return 0;
  return Math.min(1_000_000, Math.max(0, value));
}

export function boundedFilterQuery(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return undefined;
  return Array.from(normalized).slice(0, MAX_DATA_GRID_FILTER_LENGTH).join("");
}

export function filterDataGridRows(
  rows: readonly DataGridRow[],
  columns: readonly DataGridColumn[],
  query: string | undefined,
  columnIds: readonly string[] | undefined,
): readonly DataGridRow[] {
  if (query === undefined) return rows;
  const normalizedQuery = boundedDataGridText(query).toLocaleLowerCase("en-US");
  const requestedColumns = new Set<string>((columnIds ?? []).slice(0, MAX_DATA_GRID_COLUMNS));
  const indices = columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => requestedColumns.size === 0 || requestedColumns.has(column.id))
    .map(({ index }) => index);
  return rows.filter((row) => {
    const rowLabel = boundedDataGridText(row.label ?? String(row.id));
    if (rowLabel.toLocaleLowerCase("en-US").includes(normalizedQuery)) return true;
    return indices.some((index) =>
      boundedDataGridText(row.cells[index]).toLocaleLowerCase("en-US").includes(normalizedQuery),
    );
  });
}

function boundedDataGridText(value: DataGridCell | string): string {
  return tableCell(value).slice(0, MAX_DATA_GRID_COMPARE_LENGTH);
}

export function dataGridValue(
  selectedLabel: string | undefined,
  activeLabel: string | undefined,
  emptyLabel: string,
  filterQuery: string | undefined,
  visibleRowCount: number,
): string {
  if (filterQuery !== undefined) {
    return `${String(visibleRowCount)} matching ${visibleRowCount === 1 ? "row" : "rows"} for ${filterQuery}`;
  }
  return selectedLabel ?? (activeLabel === "" ? undefined : activeLabel) ?? emptyLabel;
}

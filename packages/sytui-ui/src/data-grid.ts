import type { CatalogueComponent } from "./component-types.ts";
import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import type { TableController } from "@sytui/controllers";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  disableBindings,
  cells,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeCollectionLabel,
  activeTabIndex,
  cellLayout,
  cleanProps,
  collectionItemKeys,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
  tableCell,
} from "./component-utils.ts";
import { boundedTableCount, compositeWindowRange } from "./composite-window.ts";
import { responsiveMode, boundedColumns, suffixedId } from "./catalogue/shell-policy.ts";
import { Text } from "./controls.ts";
import { selectionCell, selectionMarker } from "./selection.ts";

/** Keep the grid header and each materialized row below the scene budget. */
export const MAX_DATA_GRID_COLUMNS = 256;
export const MAX_DATA_GRID_MATERIALIZED_ROWS = 512;
export const DEFAULT_DATA_GRID_MATERIALIZED_ROWS = 16;
/** Keep comparison work bounded when a caller supplies an unbounded data set. */
const MAX_DATA_GRID_SORT_ROWS = 100_000;
const MAX_DATA_GRID_COLUMN_WIDTH = 512;
const MAX_DATA_GRID_FILTER_LENGTH = 4_096;
const MAX_DATA_GRID_COMPARE_LENGTH = 4_096;
const MIN_WIDE_COLUMN_WIDTH = 10;

export type DataGridCell = string | number | bigint | undefined;

export interface DataGridColumn {
  readonly id: string;
  readonly label: string;
  /** Fixed terminal-cell width for wide layouts; omitted columns share space. */
  readonly width?: number;
  /** Disable the header sort route for columns that are not orderable. */
  readonly sortable?: boolean;
}

export interface DataGridRow {
  readonly id: UIKey;
  readonly cells: readonly DataGridCell[];
  readonly label?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly active?: boolean;
  readonly commandId?: string;
}

export interface DataGridProps extends UICommonProps {
  readonly label?: string;
  readonly columns: readonly DataGridColumn[];
  readonly rows: readonly DataGridRow[];
  /** Terminal width used to switch the grid to labeled records. */
  readonly viewportColumns?: number;
  /** Case-insensitive bounded text filter applied to row labels and cells. */
  readonly filterQuery?: string;
  /** Optional column IDs searched by `filterQuery`; omitted means every column. */
  readonly filterColumnIds?: readonly string[];
  /** Column ID used for deterministic, controlled row ordering. */
  readonly sortColumnId?: string;
  /** Controlled order; aliases keep keyboard/action integrations ergonomic. */
  readonly sortDirection?: "ascending" | "descending" | "asc" | "desc";
  /** Command emitted by sortable headers; the action ID is the column ID. */
  readonly sortCommandId?: string;
  /** Horizontal scroll offset for fixed-width wide columns. */
  readonly offsetColumn?: number;
  readonly selectedId?: UIKey;
  /** Focused row identity; selection and focus can be controlled separately. */
  readonly activeId?: UIKey;
  /** Alias for callers that name the focused identity explicitly as a row. */
  readonly activeRowId?: UIKey;
  /** Maximum body rows materialized around the active row. */
  readonly maxMaterializedRows?: number;
  /** Familiar aliases for the materialization bound. */
  readonly maxVisibleRows?: number;
  readonly maxVisibleItems?: number;
  readonly rowCommandId?: string;
  readonly emptyLabel?: string;
  readonly navigation?: boolean;
  readonly controller?: TableController;
}

/**
 * A bounded grid for keyboard-first data-dense surfaces. Rows and sortable
 * column headers are focus stops; both expose keyboard and pointer routes.
 */
export const DataGrid: CatalogueComponent<DataGridProps> = (props: DataGridProps): UIElement => {
  const {
    children,
    columns: sourceColumns,
    rows,
    viewportColumns,
    filterQuery: sourceFilterQuery,
    filterColumnIds,
    sortColumnId,
    sortDirection: sourceSortDirection,
    sortCommandId = "data-grid.sort",
    offsetColumn = 0,
    selectedId,
    activeId,
    activeRowId,
    maxMaterializedRows,
    maxVisibleRows,
    maxVisibleItems,
    rowCommandId = "data-grid.select",
    emptyLabel = "no rows",
    label = "data grid",
    navigation = true,
    controller,
    bindings,
    ...rest
  } = props;
  const columns = sourceColumns.slice(0, MAX_DATA_GRID_COLUMNS);
  const filterQuery = boundedFilterQuery(sourceFilterQuery);
  const filteredRows = filterDataGridRows(rows, columns, filterQuery, filterColumnIds);
  const sortDirection = boundedSortDirection(sourceSortDirection);
  const visibleSourceRows = sortDataGridRows(filteredRows, columns, sortColumnId, sortDirection);
  const visibleRowKeys = collectionItemKeys(visibleSourceRows.map((row) => row.id));
  const viewportWidth = boundedColumns(viewportColumns);
  const compact = dataGridNeedsStacking(viewportWidth, columns.length);
  const selection = matchingGridSelection(controller, visibleSourceRows);
  const activeIndex = dataGridActiveIndex(
    visibleSourceRows,
    activeId,
    activeRowId,
    selectedId,
    selection?.activeIndex,
  );
  const enabledCount = visibleSourceRows.reduce(
    (count, row) => count + (row.disabled === true ? 0 : 1),
    0,
  );
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const requestedRows = maxMaterializedRows ?? maxVisibleRows ?? maxVisibleItems;
  const materializedRows = Math.min(
    MAX_DATA_GRID_MATERIALIZED_ROWS,
    boundedTableCount(requestedRows, columns.length),
  );
  const range = compositeWindowRange(visibleSourceRows.length, activeIndex, materializedRows);
  const headerId = suffixedId(rest.id, "header");
  const header = dataGridHeader(
    label,
    columns,
    compact,
    headerId,
    sortColumnId,
    sortDirection,
    sortCommandId,
    surfaceDisabled,
  );
  const rowChildren = dataGridRows({
    columns,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows: visibleSourceRows,
    selectedId,
    selection,
    activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
    ownerId: rest.id,
    rowKeys: visibleRowKeys,
  });
  const gridValue = dataGridValue(
    selectedDataGridRowLabel(visibleSourceRows, selection, selectedId),
    activeCollectionLabel(visibleSourceRows, activeIndex),
    emptyLabel,
    filterQuery,
    visibleSourceRows.length,
  );
  const scrollOffset = dataGridActiveScrollOffset(
    visibleSourceRows.length,
    range.start,
    range.end,
    activeIndex,
    compact,
    columns.length,
    requestedRows !== undefined,
  );
  return renderDataGridSurface({
    children,
    emptyLabel,
    gridValue,
    header,
    headerId,
    label,
    offsetColumn,
    rest,
    rowChildren,
    scrollOffset,
    surfaceDisabled,
    visibleStart: range.start,
    visibleRows: visibleSourceRows.slice(range.start, range.end),
    visibleRowKeys,
    ownerId: rest.id,
  });
};

interface DataGridSurfaceOptions {
  readonly children: DataGridProps["children"];
  readonly emptyLabel: string;
  readonly gridValue: string;
  readonly header: UIElement;
  readonly headerId: UIKey | undefined;
  readonly label: string;
  readonly offsetColumn: number;
  readonly rest: UICommonProps;
  readonly rowChildren: readonly UIElement[];
  readonly scrollOffset: number;
  readonly surfaceDisabled: boolean;
  readonly visibleStart: number;
  readonly visibleRows: readonly DataGridRow[];
  readonly visibleRowKeys: readonly (UIKey | undefined)[];
  readonly ownerId: UIKey | undefined;
}

function renderDataGridSurface(options: DataGridSurfaceOptions): UIElement {
  const {
    children,
    emptyLabel,
    gridValue,
    header,
    headerId,
    label,
    offsetColumn,
    rest,
    rowChildren,
    scrollOffset,
    surfaceDisabled,
    visibleStart,
    visibleRows,
    visibleRowKeys,
    ownerId,
  } = options;
  return NativeScrollArea(
    cleanProps({
      ...rest,
      label,
      offsetColumn: boundedDataGridOffset(offsetColumn),
      offsetRow: scrollOffset,
      children: [
        header,
        ...(rowChildren.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : rowChildren),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeInteraction(
        mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
        {
          disabled: surfaceDisabled,
          focusable: false,
        },
      ),
      semantics: withRole(
        withRelationships({ ...rest.semantics, value: rest.semantics?.value ?? gridValue }, [
          ...(headerId === undefined ? [] : [headerId]),
          ...visibleRows
            .map((_, offset) =>
              scopedNodeId(
                ownerId,
                "data-grid-row",
                visibleRowKeys[visibleStart + offset],
                visibleStart + offset,
              ),
            )
            .filter((id): id is NonNullable<typeof id> => id !== undefined),
        ]),
        "grid",
        label,
      ),
    }),
  );
}

interface DataGridRowsOptions {
  readonly columns: readonly DataGridColumn[];
  readonly compact: boolean;
  readonly enabledCount: number;
  readonly label: string;
  readonly navigation: boolean;
  readonly range: Readonly<{ readonly start: number; readonly end: number }>;
  readonly rowCommandId: string;
  readonly rows: readonly DataGridRow[];
  readonly rowKeys: readonly (UIKey | undefined)[];
  readonly selectedId: UIKey | undefined;
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly activeIndex: number;
  readonly routedBindings: DataGridProps["bindings"];
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
  readonly ownerId: UIKey | undefined;
}

function dataGridRows(options: DataGridRowsOptions): readonly UIElement[] {
  const {
    columns,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows,
    rowKeys,
    selectedId,
    selection,
    activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
    ownerId,
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const rowKey = rowKeys[index];
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowLabel = row.label ?? `row ${String(row.id)}`;
    const rowCellIds = columns.map((_, columnIndex) => cellId(ownerId, rowKey, index, columnIndex));
    const rowNodeId = scopedNodeId(ownerId, "data-grid-row", rowKey, index);
    const rowCells = columns.map((column, columnIndex) =>
      dataGridRowCell(
        row,
        column,
        columnIndex,
        columns.length,
        compact,
        viewportWidth,
        selected,
        rowCellIds,
        rowNodeId,
      ),
    );
    return scopedView(
      cleanProps({
        label: rowLabel,
        children: rowCells,
        style: mergeInteraction(
          mergeLayout(undefined, {
            direction: compact ? "column" : "row",
            height: cells(compact ? Math.max(1, columns.length) : 1),
            overflow: "clip",
          }),
          {
            disabled,
            focusable: !disabled && index === activeIndex,
          },
        ),
        semantics: withRole(
          withRelationships(
            withSelection({ value: String(row.id) }, selected, disabled),
            rowCellIds.filter((id): id is NonNullable<typeof id> => id !== undefined),
          ),
          "row",
          rowLabel,
        ),
        bindings: [
          ...(index === activeIndex && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            row.commandId ?? rowCommandId,
            `select ${rowLabel}`,
            disabled,
            ["Enter", " "],
            row.id,
          ),
          ...(navigation && enabledCount > 0 && index === activeIndex
            ? selectionNavigationBindings(label, disabled)
            : []),
        ],
      }),
      ownerId,
      "data-grid-row",
      rowKey,
      index,
    );
  });
}

function dataGridActiveIndex(
  rows: readonly DataGridRow[],
  activeId: UIKey | undefined,
  activeRowId: UIKey | undefined,
  selectedId: UIKey | undefined,
  controllerIndex: number | undefined,
): number {
  if (controllerIndex !== undefined) {
    const controllerRow = rows[controllerIndex];
    if (controllerRow !== undefined && controllerRow.disabled !== true) return controllerIndex;
  }
  for (const candidateId of [activeId, activeRowId]) {
    if (candidateId === undefined) continue;
    const index = rows.findIndex((row) => row.disabled !== true && sameKey(row.id, candidateId));
    if (index >= 0) return index;
  }
  const explicitActive = rows.findIndex((row) => row.active === true && row.disabled !== true);
  if (explicitActive >= 0) return explicitActive;
  return activeTabIndex(rows, selectedId);
}

function matchingGridSelection(
  controller: TableController | undefined,
  rows: readonly DataGridRow[],
): ReturnType<typeof matchingSelectionSnapshot> {
  return controller === undefined
    ? undefined
    : matchingSelectionSnapshot(
        controller.snapshot,
        rows.map((row) => row.id),
      );
}

function dataGridNeedsStacking(viewportColumns: number, columnCount: number): boolean {
  if (responsiveMode(viewportColumns) === "narrow") return true;
  return columnCount > Math.max(1, Math.floor(viewportColumns / MIN_WIDE_COLUMN_WIDTH));
}

function dataGridHeaderCell(
  column: DataGridColumn,
  id: UIKey | undefined,
  layout: ReturnType<typeof cellLayout>,
  headerId: UIKey | undefined,
  sortColumnId: string | undefined,
  sortDirection: "ascending" | "descending" | undefined,
  sortCommandId: string,
  surfaceDisabled: boolean,
): UIElement {
  const sortable = column.sortable !== false && !surfaceDisabled;
  const sorted = sortColumnId === column.id && sortDirection !== undefined;
  const sortLabel = sorted ? `${column.label} [${sortDirection}]` : column.label;
  const semantics = withRole(
    withRelationships(
      {
        ...(!sorted ? {} : { value: `sorted ${sortDirection}` }),
        ...(surfaceDisabled ? { state: { disabled: true } } : {}),
      },
      headerId === undefined ? [] : [headerId],
    ),
    "columnheader",
    column.label,
  );
  return Text({
    ...(id === undefined ? {} : { id }),
    text: sortLabel,
    style: mergeInteraction(mergeLayout(undefined, layout), {
      disabled: surfaceDisabled,
      focusable: sortable,
    }),
    ...(sortable
      ? {
          bindings: actionBindings(
            sortCommandId,
            `sort by ${column.label}`,
            surfaceDisabled,
            ["Enter", " "],
            column.id,
          ),
        }
      : {}),
    semantics,
  });
}

function dataGridHeader(
  label: string,
  columns: readonly DataGridColumn[],
  compact: boolean,
  headerId: UIKey | undefined,
  sortColumnId: string | undefined,
  sortDirection: "ascending" | "descending" | undefined,
  sortCommandId: string,
  surfaceDisabled: boolean,
): UIElement {
  const headerCellIds = columns.map((_, columnIndex) =>
    headerId === undefined ? undefined : suffixedId(headerId, `cell-${String(columnIndex)}`),
  );
  const headerRelationships = headerCellIds.filter((id): id is UIKey => id !== undefined);
  if (!compact) {
    return NativeView(
      cleanProps({
        ...(headerId === undefined ? {} : { id: headerId }),
        label: `${label} columns`,
        children: columns.map((column, columnIndex) =>
          dataGridHeaderCell(
            column,
            headerCellIds[columnIndex],
            cellLayoutForColumn(column, columns.length, false),
            headerId,
            sortColumnId,
            sortDirection,
            sortCommandId,
            surfaceDisabled,
          ),
        ),
        style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
        semantics: withRole(
          withRelationships(undefined, headerRelationships),
          "row",
          `${label} columns`,
        ),
      }),
    );
  }
  const compactHeaderCells = columns.map((column, columnIndex) =>
    dataGridHeaderCell(
      column,
      headerCellIds[columnIndex],
      cellLayoutForColumn(column, 1, true),
      headerId,
      sortColumnId,
      sortDirection,
      sortCommandId,
      surfaceDisabled,
    ),
  );
  return NativeView(
    cleanProps({
      ...(headerId === undefined ? {} : { id: headerId }),
      label: `${label} records`,
      children:
        compactHeaderCells.length === 0
          ? [
              Text({
                text: "no fields",
                tone: "muted",
                style: mergeLayout(undefined, cellLayout(1)),
              }),
            ]
          : compactHeaderCells,
      style: mergeLayout(undefined, {
        direction: "column",
        height: cells(Math.max(1, columns.length)),
        overflow: "clip",
      }),
      semantics: withRole(
        withRelationships(undefined, headerRelationships),
        "row",
        `${label} records`,
      ),
    }),
  );
}

function cellId(
  ownerId: UIKey | undefined,
  rowKey: UIKey | undefined,
  rowIndex: number,
  columnIndex: number,
): UIKey | undefined {
  const cellKey =
    rowKey === undefined
      ? `index-${String(rowIndex)}:${String(columnIndex)}`
      : `${String(rowKey)}:${String(columnIndex)}`;
  return scopedNodeId(ownerId, "data-grid-cell", cellKey, rowIndex);
}

function dataGridRowCell(
  row: DataGridRow,
  column: DataGridColumn,
  columnIndex: number,
  columnCount: number,
  compact: boolean,
  compactWidth: number,
  selected: boolean,
  ids: readonly (UIKey | undefined)[],
  rowNodeId: UIKey | undefined,
): UIElement {
  const text = compact
    ? `${column.label}: ${tableCell(row.cells[columnIndex])}`
    : tableCell(row.cells[columnIndex]);
  const id = ids[columnIndex];
  const style = cellLayoutForColumn(column, columnCount, compact);
  if (selected && columnIndex === 0) {
    return compact
      ? responsiveSelectionCell(
          text,
          column.label,
          style,
          compactWidth,
          id,
          rowNodeId === undefined ? [] : [rowNodeId],
        )
      : selectionCell(text, column.label, style, id, rowNodeId === undefined ? [] : [rowNodeId]);
  }
  return Text({
    ...(id === undefined ? {} : { id }),
    text,
    label: column.label,
    style: mergeLayout(undefined, { ...style, height: cells(1) }),
    semantics: withRole(
      withRelationships(undefined, rowNodeId === undefined ? [] : [rowNodeId]),
      "cell",
      column.label,
    ),
  });
}

function cellLayoutForColumn(
  column: DataGridColumn,
  columnCount: number,
  compact: boolean,
): ReturnType<typeof cellLayout> {
  if (compact) return cellLayout(1);
  const width = boundedColumnWidth(column.width);
  return width === undefined ? cellLayout(columnCount) : { width: cells(width), overflow: "clip" };
}

function responsiveSelectionCell(
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
  compactWidth: number,
  id: UIKey | undefined,
  relationships: readonly UIKey[],
): UIElement {
  return NativeView(
    cleanProps({
      ...(id === undefined ? {} : { id }),
      children: [
        selectionMarker(),
        Text({
          text,
          label,
          style: mergeLayout(undefined, {
            ...style,
            width: { kind: "cells", value: Math.max(1, compactWidth - 1) },
          }),
        }),
      ],
      style: mergeLayout(undefined, { ...style, direction: "row", height: cells(1) }),
      semantics: withRole(
        withRelationships(undefined, id === undefined ? [] : relationships),
        "cell",
        label,
      ),
    }),
  );
}

function dataGridActiveScrollOffset(
  totalRows: number,
  start: number,
  end: number,
  activeIndex: number,
  compact: boolean,
  columnCount: number,
  revealWhenAllMaterialized: boolean,
): number {
  if (
    activeIndex < 0 ||
    activeIndex < start ||
    activeIndex >= end ||
    activeIndex >= totalRows ||
    (!revealWhenAllMaterialized && totalRows <= end - start)
  ) {
    return 0;
  }
  const rowHeight = compact ? Math.max(1, columnCount) : 1;
  const offset = (compact ? Math.max(1, columnCount) : 1) + (activeIndex - start) * rowHeight;
  return Number.isSafeInteger(offset) ? Math.max(0, Math.min(1_000_000, offset)) : 1_000_000;
}

function selectedDataGridRowLabel(
  rows: readonly DataGridRow[],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  selectedId: UIKey | undefined,
): string | undefined {
  const index =
    selection?.selectedIndices[0] ??
    (selectedId === undefined ? rows.findIndex((row) => row.selected === true) : -1);
  if (index >= 0) {
    const row = rows[index];
    if (row !== undefined && row.disabled !== true) return row.label ?? String(row.id);
  }
  if (selectedId !== undefined) {
    const row = rows.find((candidate) => sameKey(candidate.id, selectedId));
    if (row !== undefined && row.disabled !== true) return row.label ?? String(row.id);
  }
  return undefined;
}

function boundedSortDirection(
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

function sortDataGridRows(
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

function boundedColumnWidth(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value)) return undefined;
  return Math.min(MAX_DATA_GRID_COLUMN_WIDTH, Math.max(1, value));
}

function boundedDataGridOffset(value: number): number {
  if (!Number.isSafeInteger(value)) return 0;
  return Math.min(1_000_000, Math.max(0, value));
}

function boundedFilterQuery(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return undefined;
  return Array.from(normalized).slice(0, MAX_DATA_GRID_FILTER_LENGTH).join("");
}

function filterDataGridRows(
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

function dataGridValue(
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

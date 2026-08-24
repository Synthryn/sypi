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
  activeTabIndex,
  cellLayout,
  cleanProps,
  sameKey,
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
const MAX_DATA_GRID_FILTER_LENGTH = 4_096;
const MIN_WIDE_COLUMN_WIDTH = 10;

export type DataGridCell = string | number | bigint | undefined;

export interface DataGridColumn {
  readonly id: string;
  readonly label: string;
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
 * A bounded grid for keyboard-first data-dense surfaces. Rows are the only
 * focus stops; the same row action has keyboard and primary-pointer routes.
 */
export const DataGrid: CatalogueComponent<DataGridProps> = (props: DataGridProps): UIElement => {
  const {
    children,
    columns: sourceColumns,
    rows,
    viewportColumns,
    filterQuery: sourceFilterQuery,
    filterColumnIds,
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
  const visibleSourceRows = filterDataGridRows(rows, columns, filterQuery, filterColumnIds);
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
  const visibleRows = visibleSourceRows.slice(range.start, range.end);
  const headerId = suffixedId(rest.id, "header");
  const header = dataGridHeader(label, columns, compact, headerId);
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
  });
  const selectedLabel = selectedDataGridRowLabel(visibleSourceRows, selection, selectedId);
  const activeLabel =
    activeIndex < 0
      ? undefined
      : (visibleSourceRows[activeIndex]?.label ?? String(visibleSourceRows[activeIndex]?.id ?? ""));
  const gridValue = dataGridValue(
    selectedLabel,
    activeLabel,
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
  return NativeScrollArea(
    cleanProps({
      ...rest,
      label,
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
          ...visibleRows.map((row) => row.id),
        ]),
        "grid",
        label,
      ),
    }),
  );
};

interface DataGridRowsOptions {
  readonly columns: readonly DataGridColumn[];
  readonly compact: boolean;
  readonly enabledCount: number;
  readonly label: string;
  readonly navigation: boolean;
  readonly range: Readonly<{ readonly start: number; readonly end: number }>;
  readonly rowCommandId: string;
  readonly rows: readonly DataGridRow[];
  readonly selectedId: UIKey | undefined;
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly activeIndex: number;
  readonly routedBindings: DataGridProps["bindings"];
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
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
    selectedId,
    selection,
    activeIndex,
    routedBindings,
    surfaceDisabled,
    viewportWidth,
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowLabel = row.label ?? `row ${String(row.id)}`;
    const rowCellIds = columns.map((_, columnIndex) => cellId(row.id, columnIndex));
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
      ),
    );
    return NativeView(
      cleanProps({
        id: row.id,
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
            rowCellIds,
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

function dataGridHeader(
  label: string,
  columns: readonly DataGridColumn[],
  compact: boolean,
  headerId: UIKey | undefined,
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
          Text({
            ...(headerCellIds[columnIndex] === undefined ? {} : { id: headerCellIds[columnIndex] }),
            text: column.label,
            style: mergeLayout(undefined, cellLayout(columns.length)),
            semantics: withRole(
              withRelationships(undefined, headerId === undefined ? [] : [headerId]),
              "columnheader",
              column.label,
            ),
          }),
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
    Text({
      ...(headerCellIds[columnIndex] === undefined ? {} : { id: headerCellIds[columnIndex] }),
      text: column.label,
      style: mergeLayout(undefined, cellLayout(1)),
      semantics: withRole(
        withRelationships(undefined, headerId === undefined ? [] : [headerId]),
        "columnheader",
        column.label,
      ),
    }),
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

function cellId(rowId: UIKey, columnIndex: number): string {
  return String(suffixedId(rowId, `cell-${String(columnIndex)}`));
}

function dataGridRowCell(
  row: DataGridRow,
  column: DataGridColumn,
  columnIndex: number,
  columnCount: number,
  compact: boolean,
  compactWidth: number,
  selected: boolean,
  ids: readonly string[],
): UIElement {
  const text = compact
    ? `${column.label}: ${tableCell(row.cells[columnIndex])}`
    : tableCell(row.cells[columnIndex]);
  const id = ids[columnIndex];
  if (id === undefined) throw new Error("data grid cell identity is missing");
  const style = cellLayout(compact ? 1 : columnCount);
  if (selected && columnIndex === 0) {
    return compact
      ? responsiveSelectionCell(text, column.label, style, compactWidth, id, [row.id])
      : selectionCell(text, column.label, style, id, [row.id]);
  }
  return Text({
    id,
    text,
    label: column.label,
    style: mergeLayout(undefined, { ...style, height: cells(1) }),
    semantics: withRole(withRelationships(undefined, [row.id]), "cell", column.label),
  });
}

function responsiveSelectionCell(
  text: string,
  label: string,
  style: ReturnType<typeof cellLayout>,
  compactWidth: number,
  id: UIKey,
  relationships: readonly UIKey[],
): UIElement {
  return NativeView(
    cleanProps({
      id,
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
      semantics: withRole(withRelationships(undefined, relationships), "cell", label),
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
  const normalizedQuery = query.toLocaleLowerCase("en-US");
  const requestedColumns = new Set<string>((columnIds ?? []).slice(0, MAX_DATA_GRID_COLUMNS));
  const indices = columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => requestedColumns.size === 0 || requestedColumns.has(column.id))
    .map(({ index }) => index);
  return rows.filter((row) => {
    const rowLabel = row.label ?? String(row.id);
    if (rowLabel.toLocaleLowerCase("en-US").includes(normalizedQuery)) return true;
    return indices.some((index) =>
      tableCell(row.cells[index]).toLocaleLowerCase("en-US").includes(normalizedQuery),
    );
  });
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

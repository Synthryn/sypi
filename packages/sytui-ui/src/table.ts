import {
  ScrollArea as NativeScrollArea,
  View as NativeView,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  cells,
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withRole,
  withRelationships,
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
import { Text } from "./controls.ts";
import {
  boundedTableCount,
  compositeWindowRange,
  type CompositeWindowRange,
} from "./composite-window.ts";
import { selectionCell, selectionMarker } from "./selection.ts";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import type { CatalogueComponent, TableProps } from "./component-types.ts";

const MIN_WIDE_COLUMN_WIDTH = 10;
/** Keep a hostile column declaration below the shared scene node budget. */
export const MAX_TABLE_COLUMNS = 256;

/** A responsive table; caller bindings follow its single active row. */
export const Table: CatalogueComponent<TableProps> = (props: TableProps): UIElement => {
  const {
    children,
    columns,
    rows,
    viewportColumns,
    selectedId,
    maxVisibleItems,
    rowCommandId = "table.select",
    emptyLabel = "no rows",
    label = "table",
    navigation = true,
    controller,
    bindings,
    ...rest
  } = props;
  // A repeated row key would make the row and its cells collide during scene
  // admission. Keep the first occurrence so every action target is unique.
  const uniqueRows = uniqueTableRows(rows);
  const tableColumnsSource = columns.slice(0, MAX_TABLE_COLUMNS);
  const compact = tableNeedsStacking(boundedColumns(viewportColumns), tableColumnsSource.length);
  const viewportWidth = boundedColumns(viewportColumns);
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          uniqueRows.map((row) => row.id),
        );
  const activeIndex = activeTabIndex(uniqueRows, selectedId, selection?.activeIndex);
  const headerId = suffixedId(rest.id, "header");
  const header = tableHeader(label, tableColumnsSource, compact, headerId);
  const enabledCount = uniqueRows.reduce(
    (count, row) => count + (row.disabled === true ? 0 : 1),
    0,
  );
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const range = compositeWindowRange(
    uniqueRows.length,
    activeIndex,
    boundedTableCount(maxVisibleItems, tableColumnsSource.length),
  );
  const visibleRows = uniqueRows.slice(range.start, range.end);
  const rowChildren = tableRows({
    activeIndex,
    columns: tableColumnsSource,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows: uniqueRows,
    routedBindings,
    selectedId,
    selection,
    surfaceDisabled,
    viewportWidth,
  });
  const selectedRowLabel = selectedTableRowLabel(uniqueRows, selection, selectedId);
  const scrollOffset = tableActiveScrollOffset(
    uniqueRows.length,
    range.start,
    range.end,
    activeIndex,
    compact,
    tableColumnsSource.length,
    maxVisibleItems !== undefined,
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
        withRelationships(
          { ...rest.semantics, value: rest.semantics?.value ?? selectedRowLabel ?? emptyLabel },
          [...(headerId === undefined ? [] : [headerId]), ...visibleRows.map((row) => row.id)],
        ),
        "grid",
        label,
      ),
    }),
  );
};

export type { TableProps };

function uniqueTableRows(rows: TableProps["rows"]): TableProps["rows"] {
  const seen = new Set<string>();
  const unique: TableProps["rows"][number][] = [];
  for (const row of rows) {
    const key = String(row.id);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

interface TableRowsOptions {
  readonly activeIndex: number;
  readonly columns: TableProps["columns"];
  readonly compact: boolean;
  readonly enabledCount: number;
  readonly label: string;
  readonly navigation: boolean;
  readonly range: CompositeWindowRange;
  readonly rowCommandId: string;
  readonly rows: TableProps["rows"];
  readonly routedBindings: TableProps["bindings"];
  readonly selectedId: TableProps["selectedId"];
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly surfaceDisabled: boolean;
  readonly viewportWidth: number;
}

function tableRows(options: TableRowsOptions): readonly UIElement[] {
  const {
    activeIndex,
    columns,
    compact,
    enabledCount,
    label,
    navigation,
    range,
    rowCommandId,
    rows,
    routedBindings,
    selectedId,
    selection,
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
    const rowCellIds = columns.map((_, columnIndex) => cellId(row.id, columnIndex));
    const rowCells = columns.map((column, columnIndex) =>
      tableRowCell(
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
        label: `row ${String(row.id)}`,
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
          withRelationships(withSelection({}, selected, disabled), rowCellIds),
          "row",
          `row ${String(row.id)}`,
        ),
        bindings: [
          ...(index === activeIndex && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            row.commandId ?? rowCommandId,
            `select row ${String(row.id)}`,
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

function tableHeader(
  label: string,
  columns: TableProps["columns"],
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
        style: mergeLayout(undefined, {
          direction: "row",
          height: cells(1),
          overflow: "clip",
        }),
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

function cellId(rowId: TableProps["rows"][number]["id"], columnIndex: number): string {
  return String(suffixedId(rowId, `cell-${String(columnIndex)}`));
}

function tableRowCell(
  row: TableProps["rows"][number],
  column: TableProps["columns"][number],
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
  const style = cellLayout(compact ? 1 : columnCount);
  const id = ids[columnIndex];
  if (id === undefined) throw new Error("table cell identity is missing");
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

function tableNeedsStacking(viewportColumns: number, columnCount: number): boolean {
  if (responsiveMode(viewportColumns) === "narrow") return true;
  return columnCount > Math.max(1, Math.floor(viewportColumns / MIN_WIDE_COLUMN_WIDTH));
}

function tableActiveScrollOffset(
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

function selectedTableRowLabel(
  rows: TableProps["rows"],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  selectedId: TableProps["selectedId"],
): string | undefined {
  const index =
    selection?.activeIndex ??
    (selectedId === undefined ? rows.findIndex((row) => row.selected === true) : -1);
  if (index >= 0) {
    const row = rows[index];
    if (row !== undefined && row.disabled !== true) return String(row.id);
  }
  if (selectedId !== undefined) {
    const row = rows.find((candidate) => sameKey(candidate.id, selectedId));
    return row?.disabled === true ? undefined : row === undefined ? undefined : String(row.id);
  }
  return undefined;
}

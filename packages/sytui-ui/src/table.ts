import {
  createViewportElement,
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
  collectionActionId,
  sameKey,
  scopedNodeId,
  scopedView,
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
import { boundedCompositeActiveOffset } from "./scroll-area.ts";
import type { CatalogueComponent, TableProps } from "./component-types.ts";

const MIN_WIDE_COLUMN_WIDTH = 10;
/** Keep a hostile column declaration below the shared scene node budget. */
export const MAX_TABLE_COLUMNS = 256;

/** A responsive table; caller bindings follow its single active row. */
export const Table: CatalogueComponent<TableProps> = (props: TableProps): UIElement => {
  if (props.viewportColumns === undefined) {
    const fallback = renderTable({ ...props, viewportColumns: boundedColumns(undefined) });
    return createViewportElement(
      ({ viewport }) => renderTable({ ...props, viewportColumns: viewport.columns }),
      undefined,
      fallback.key,
      fallback,
    );
  }
  return renderTable(props);
};

function renderTable(props: TableProps): UIElement {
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
  const viewportWidth = boundedColumns(viewportColumns);
  const compact = tableNeedsStacking(viewportWidth, tableColumnsSource.length);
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
    ownerId: rest.id,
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
          [
            ...(headerId === undefined ? [] : [headerId]),
            ...visibleRows
              .map((row, offset) =>
                scopedNodeId(rest.id, "table-row", row.id, range.start + offset),
              )
              .filter((id): id is NonNullable<typeof id> => id !== undefined),
          ],
        ),
        "grid",
        label,
      ),
    }),
  );
}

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
  readonly ownerId: UIKey | undefined;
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
    ownerId,
  } = options;
  return rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowCellIds = columns.map((_, columnIndex) => cellId(ownerId, row.id, index, columnIndex));
    const rowNodeId = scopedNodeId(ownerId, "table-row", row.id, index);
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
        rowNodeId,
      ),
    );
    return scopedView(
      cleanProps({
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
          withRelationships(
            withSelection({}, selected, disabled),
            rowCellIds.filter((id): id is NonNullable<typeof id> => id !== undefined),
          ),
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
            collectionActionId(ownerId, "table-row", row.id, index),
          ),
          ...(navigation && enabledCount > 0 && index === activeIndex
            ? selectionNavigationBindings(label, disabled)
            : []),
        ],
      }),
      ownerId,
      "table-row",
      row.id,
      index,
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

function cellId(
  ownerId: UIKey | undefined,
  rowId: TableProps["rows"][number]["id"],
  rowIndex: number,
  columnIndex: number,
): UIKey | undefined {
  return scopedNodeId(ownerId, "table-cell", `${String(rowId)}:${String(columnIndex)}`, rowIndex);
}

function tableRowCell(
  row: TableProps["rows"][number],
  column: TableProps["columns"][number],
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
  const style = cellLayout(compact ? 1 : columnCount);
  const id = ids[columnIndex];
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
  const rowHeight = compact ? Math.max(1, columnCount) : 1;
  return boundedCompositeActiveOffset(
    totalRows,
    start,
    end,
    activeIndex,
    rowHeight,
    compact ? Math.max(1, columnCount) : 1,
    revealWhenAllMaterialized,
  );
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

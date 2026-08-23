import { View as NativeView, type UIElement, type UIKey } from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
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
import { selectionCell } from "./selection.ts";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import type { TableProps } from "./component-types.ts";

const MAX_TABLE_ROWS = 2_048;
const DEFAULT_VISIBLE_ROWS = 16;

/** A responsive table; caller bindings follow its single active row. */
export const Table = (props: TableProps): UIElement => {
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
  const compact = responsiveMode(boundedColumns(viewportColumns)) === "narrow";
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          rows.map((row) => row.id),
        );
  const activeIndex = activeTabIndex(rows, selectedId, selection?.activeIndex);
  const headerId = suffixedId(rest.id, "header");
  const header = tableHeader(label, columns, compact, headerId);
  const enabledCount = rows.reduce((count, row) => count + (row.disabled === true ? 0 : 1), 0);
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const range = visibleRange(rows.length, activeIndex, boundedCount(maxVisibleItems));
  const visibleRows = rows.slice(range.start, range.end);
  const rowChildren = rows.slice(range.start, range.end).map((row, offset) => {
    const index = range.start + offset;
    const disabled = surfaceDisabled || row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowCellIds = columns.map((_, columnIndex) => cellId(row.id, columnIndex));
    const rowCells = columns.map((column, columnIndex) =>
      tableRowCell(row, column, columnIndex, columns.length, compact, selected, rowCellIds),
    );
    return NativeView(
      cleanProps({
        id: row.id,
        label: `row ${String(row.id)}`,
        children: rowCells,
        style: mergeInteraction(
          mergeLayout(undefined, { direction: compact ? "column" : "row", overflow: "clip" }),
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
  const selectedRowLabel = selectedTableRowLabel(rows, selection, selectedId);
  return NativeView(
    cleanProps({
      ...rest,
      label,
      children: [
        header,
        ...(rowChildren.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : rowChildren),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeInteraction(mergeLayout(rest.style, { direction: "column", overflow: "clip" }), {
        disabled: surfaceDisabled,
        focusable: false,
      }),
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
        style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
        semantics: withRole(
          withRelationships(undefined, headerRelationships),
          "row",
          `${label} columns`,
        ),
      }),
    );
  }
  const compactHeaderCellId = headerCellIds[0];
  return NativeView(
    cleanProps({
      ...(headerId === undefined ? {} : { id: headerId }),
      label: `${label} records`,
      children: [
        Text({
          ...(compactHeaderCellId === undefined ? {} : { id: compactHeaderCellId }),
          text: `${label} records`,
          tone: "accent",
          semantics: withRole(
            withRelationships(undefined, headerId === undefined ? [] : [headerId]),
            "columnheader",
            `${label} records`,
          ),
        }),
        Text({
          text:
            columns.length === 0 ? "no fields" : columns.map((column) => column.label).join(", "),
          tone: "muted",
        }),
      ],
      style: mergeLayout(undefined, { direction: "column", overflow: "clip" }),
      semantics: withRole(
        withRelationships(
          undefined,
          compactHeaderCellId === undefined ? [] : [compactHeaderCellId],
        ),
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
    return selectionCell(text, column.label, style, id, [row.id]);
  }
  return Text({
    id,
    text,
    label: column.label,
    style: mergeLayout(undefined, style),
    semantics: withRole(withRelationships(undefined, [row.id]), "cell", column.label),
  });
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

function boundedCount(value: number | undefined): number {
  if (value === undefined) return DEFAULT_VISIBLE_ROWS;
  return Number.isSafeInteger(value)
    ? Math.min(MAX_TABLE_ROWS, Math.max(1, value))
    : DEFAULT_VISIBLE_ROWS;
}

function visibleRange(
  total: number,
  activeIndex: number,
  maximum: number,
): Readonly<{ readonly start: number; readonly end: number }> {
  if (total <= maximum) return { start: 0, end: total };
  const focusIndex = activeIndex < 0 ? 0 : Math.min(activeIndex, total - 1);
  const start = Math.max(0, Math.min(focusIndex - Math.floor((maximum - 1) / 2), total - maximum));
  return { start, end: start + maximum };
}

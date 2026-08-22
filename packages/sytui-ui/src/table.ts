import { View as NativeView, type UIElement } from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import { mergeInteraction, mergeLayout, withRole, withSelection } from "./component-helpers.ts";
import { actionBindings, cellLayout, cleanProps, sameKey, tableCell } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionCell } from "./selection.ts";
import type { TableProps } from "./component-types.ts";

/** A responsive grid that divides columns into equal, clipped cell tracks. */
export const Table = (props: TableProps): UIElement => {
  const {
    children,
    columns,
    rows,
    selectedId,
    rowCommandId = "table.select",
    emptyLabel = "no rows",
    label = "table",
    controller,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          rows.map((row) => row.id),
        );
  const header = NativeView(
    cleanProps({
      label: `${label} columns`,
      children: columns.map((column) =>
        Text({ text: column.label, style: mergeLayout(undefined, cellLayout(columns.length)) }),
      ),
      style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
      semantics: withRole({}, "heading", `${label} columns`),
    }),
  );
  const rowChildren = rows.map((row, index) => {
    const disabled = row.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? row.selected === true : sameKey(row.id, selectedId)));
    const rowCells = columns.map((column, columnIndex) => {
      const text = tableCell(row.cells[columnIndex]);
      const style = cellLayout(columns.length);
      return selected && columnIndex === 0
        ? selectionCell(text, column.label, style)
        : Text({ text, label: column.label, style: mergeLayout(undefined, style) });
    });
    return NativeView(
      cleanProps({
        id: row.id,
        label: `row ${String(row.id)}`,
        children: rowCells,
        style: mergeInteraction(mergeLayout(undefined, { direction: "row", overflow: "clip" }), {
          disabled,
          focusable: true,
        }),
        semantics: withRole(
          withSelection({}, selected, disabled),
          "listitem",
          `row ${String(row.id)}`,
        ),
        bindings: actionBindings(
          row.commandId ?? rowCommandId,
          `select row ${String(row.id)}`,
          disabled,
          ["Enter", " "],
          row.id,
        ),
      }),
    );
  });
  return NativeView(
    cleanProps({
      ...rest,
      label,
      children: [
        header,
        ...(rowChildren.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : rowChildren),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: withRole(rest.semantics, "grid", label),
    }),
  );
};

export type { TableProps };

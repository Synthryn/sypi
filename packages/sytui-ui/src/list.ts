import { View as NativeView, type UIElement } from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import { mergeInteraction, mergeLayout, withRole, withSelection } from "./component-helpers.ts";
import { actionBindings, cleanProps, sameKey } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionLine } from "./selection.ts";
import type { ListProps } from "./component-types.ts";

/** A selectable, focusable list whose items remain safe at narrow widths. */
export const List = (props: ListProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    emptyLabel = "no items",
    label = "list",
    controller,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          items.map((item) => item.id),
        );
  const itemChildren = items.map((item, index) => {
    const disabled = item.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId)));
    return NativeView(
      cleanProps({
        id: item.id,
        label: item.label,
        children: [
          selected ? selectionLine(item.label) : Text({ text: item.label }),
          ...(item.description === undefined
            ? []
            : [Text({ text: item.description, tone: "muted" })]),
        ],
        style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
          disabled,
          focusable: true,
        }),
        semantics: withRole(
          withSelection(
            item.description === undefined ? undefined : { description: item.description },
            selected,
            disabled,
          ),
          "listitem",
          item.label,
        ),
        bindings: actionBindings(
          item.commandId ?? "list.select",
          `select ${item.label}`,
          disabled,
          ["Enter", " "],
          item.id,
        ),
      }),
    );
  });
  const visibleChildren =
    itemChildren.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : itemChildren;
  return NativeView(
    cleanProps({
      ...rest,
      label,
      children: [...visibleChildren, ...(children === undefined ? [] : [children])],
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: withRole(rest.semantics, "list", label),
    }),
  );
};

export type { ListProps };

import { View as NativeView, type UIElement } from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withRole,
  withSelection,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  cleanProps,
  sameKey,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionLine } from "./selection.ts";
import type { ListProps } from "./component-types.ts";

const MAX_LIST_ITEMS = 2_048;
const DEFAULT_VISIBLE_ITEMS = 16;

/** A selectable list; caller bindings follow its single active item. */
export const List = (props: ListProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    emptyLabel = "no items",
    label = "list",
    navigation = true,
    maxVisibleItems,
    controller,
    bindings,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          items.map((item) => item.id),
        );
  const activeIndex = activeTabIndex(items, selectedId, selection?.activeIndex);
  const selectedLabel = selectedItemLabel(items, selection, selectedId);
  const enabledCount = items.reduce((count, item) => count + (item.disabled === true ? 0 : 1), 0);
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const range = visibleRange(items.length, activeIndex, boundedCount(maxVisibleItems));
  const itemChildren = items.slice(range.start, range.end).map((item, offset) => {
    const index = range.start + offset;
    const disabled = surfaceDisabled || item.disabled === true;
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
          focusable: !disabled && index === activeIndex,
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
        bindings: [
          ...(index === activeIndex && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            item.commandId ?? "list.select",
            `select ${item.label}`,
            disabled,
            ["Enter", " "],
            item.id,
          ),
          ...(navigation && enabledCount > 0 && index === activeIndex
            ? selectionNavigationBindings(label, disabled)
            : []),
        ],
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
      style: mergeInteraction(mergeLayout(rest.style, { direction: "column", overflow: "clip" }), {
        disabled: surfaceDisabled,
        focusable: false,
      }),
      semantics: withRole(
        { ...rest.semantics, value: rest.semantics?.value ?? selectedLabel ?? emptyLabel },
        "list",
        label,
      ),
    }),
  );
};

export type { ListProps };

function selectedItemLabel(
  items: ListProps["items"],
  selection: ReturnType<typeof matchingSelectionSnapshot>,
  selectedId: ListProps["selectedId"],
): string | undefined {
  const index =
    selection?.activeIndex ??
    (selectedId === undefined ? items.findIndex((item) => item.selected === true) : -1);
  if (index >= 0) {
    const item = items[index];
    if (item !== undefined && item.disabled !== true) return item.label;
  }
  if (selectedId !== undefined) {
    const item = items.find((candidate) => sameKey(candidate.id, selectedId));
    return item?.disabled === true ? undefined : item?.label;
  }
  return undefined;
}

function boundedCount(value: number | undefined): number {
  if (value === undefined) return DEFAULT_VISIBLE_ITEMS;
  return Number.isSafeInteger(value)
    ? Math.min(MAX_LIST_ITEMS, Math.max(1, value))
    : DEFAULT_VISIBLE_ITEMS;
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

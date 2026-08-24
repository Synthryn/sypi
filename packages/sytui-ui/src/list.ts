import { ScrollArea as NativeScrollArea, type UIElement } from "@sytui/jsx";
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
  cleanProps,
  collectionActionId,
  sameKey,
  selectionNavigationBindings,
  scopedView,
  scopedNodeId,
} from "./component-utils.ts";
import { createActionBinding } from "./actions.ts";
import { Text } from "./controls.ts";
import { boundedCompositeCount, compositeWindowRange } from "./composite-window.ts";
import { selectionLine } from "./selection.ts";
import { boundedCompositeActiveOffset } from "./scroll-area.ts";
import type { CatalogueComponent, ListProps } from "./component-types.ts";

/** A selectable list; caller bindings follow its single active item. */
export const List: CatalogueComponent<ListProps> = (props: ListProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    emptyLabel = "no items",
    label = "list",
    navigation = true,
    maxVisibleItems,
    scrollCommandId,
    controller,
    bindings,
    ...rest
  } = props;
  // Keep the first repeated key so scene admission cannot create duplicate actions.
  const uniqueItems = uniqueListItems(items);
  const selection = matchingListSelection(controller, uniqueItems);
  const activeIndex = activeTabIndex(uniqueItems, selectedId, selection?.activeIndex);
  const selectedLabel = selectedItemLabel(uniqueItems, selection, selectedId);
  const enabledCount = uniqueItems.reduce(
    (count, item) => count + (item.disabled === true ? 0 : 1),
    0,
  );
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const viewportBindings = listViewportBindings(scrollCommandId, label, surfaceDisabled);
  const range = compositeWindowRange(
    uniqueItems.length,
    activeIndex,
    boundedCompositeCount(maxVisibleItems),
  );
  const itemChildren = renderListItems({
    activeIndex,
    enabledCount,
    items: uniqueItems,
    label,
    navigation,
    ownerId: rest.id,
    range,
    routedBindings,
    selectedId,
    selection,
    surfaceDisabled,
  });
  const visibleChildren =
    itemChildren.length === 0 ? [Text({ text: emptyLabel, tone: "muted" })] : itemChildren;
  const scrollOffset = boundedCompositeActiveOffset(
    uniqueItems.length,
    range.start,
    range.end,
    activeIndex,
    (index): number => (uniqueItems[index]?.description === undefined ? 1 : 2),
    0,
    maxVisibleItems !== undefined,
  );
  return NativeScrollArea(
    cleanProps({
      ...rest,
      label,
      offsetRow: scrollOffset,
      children: [...visibleChildren, ...(children === undefined ? [] : [children])],
      bindings: viewportBindings,
      style: mergeInteraction(
        mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
        {
          disabled: surfaceDisabled,
          focusable: false,
        },
      ),
      semantics: withRole(
        withRelationships(
          { ...rest.semantics, value: rest.semantics?.value ?? selectedLabel ?? emptyLabel },
          uniqueItems
            .slice(range.start, range.end)
            .map((item, offset) =>
              scopedNodeId(rest.id, "list-item", item.id, range.start + offset),
            )
            .filter((id): id is NonNullable<typeof id> => id !== undefined),
        ),
        "list",
        label,
      ),
    }),
  );
};

export type { ListProps };

interface ListItemRenderOptions {
  readonly activeIndex: number;
  readonly enabledCount: number;
  readonly items: ListProps["items"];
  readonly label: string;
  readonly navigation: boolean;
  readonly ownerId: ListProps["id"];
  readonly range: ReturnType<typeof compositeWindowRange>;
  readonly routedBindings: ListProps["bindings"];
  readonly selectedId: ListProps["selectedId"];
  readonly selection: ReturnType<typeof matchingSelectionSnapshot>;
  readonly surfaceDisabled: boolean;
}

function renderListItems(options: ListItemRenderOptions): readonly UIElement[] {
  const { items, range } = options;
  return items.slice(range.start, range.end).map((item, offset) => {
    const index = range.start + offset;
    const disabled = options.surfaceDisabled || item.disabled === true;
    const selected =
      !disabled &&
      (options.selection?.selectedIndices.includes(index) ??
        (options.selectedId === undefined
          ? item.selected === true
          : sameKey(item.id, options.selectedId)));
    return scopedView(
      cleanProps({
        label: item.label,
        children: [
          selected ? selectionLine(item.label) : Text({ text: item.label }),
          ...(item.description === undefined
            ? []
            : [Text({ text: item.description, tone: "muted" })]),
        ],
        style: mergeInteraction(
          mergeLayout(undefined, {
            direction: "column",
            height: cells(item.description === undefined ? 1 : 2),
            overflow: "clip",
          }),
          { disabled, focusable: !disabled && index === options.activeIndex },
        ),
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
          ...(index === options.activeIndex && options.routedBindings !== undefined
            ? options.routedBindings
            : []),
          ...actionBindings(
            item.commandId ?? "list.select",
            `select ${item.label}`,
            disabled,
            ["Enter", " "],
            collectionActionId(options.ownerId, "list-item", item.id, index),
          ),
          ...(options.navigation && options.enabledCount > 0 && index === options.activeIndex
            ? selectionNavigationBindings(options.label, disabled)
            : []),
        ],
      }),
      options.ownerId,
      "list-item",
      item.id,
      index,
    );
  });
}

function uniqueListItems(items: ListProps["items"]): ListProps["items"] {
  const seen = new Set<string>();
  const unique: ListProps["items"][number][] = [];
  for (const item of items) {
    const key = String(item.id);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function matchingListSelection(
  controller: ListProps["controller"],
  items: ListProps["items"],
): ReturnType<typeof matchingSelectionSnapshot> {
  return controller === undefined
    ? undefined
    : matchingSelectionSnapshot(
        controller.snapshot,
        items.map((item) => item.id),
      );
}

function scrollBinding(commandId: string, label: string) {
  return createActionBinding({
    commandId,
    title: `scroll ${label}`,
    keyboardRoutes: [],
    pointerRoutes: [{ gesture: "scroll", button: null }],
  });
}

function listViewportBindings(commandId: string | undefined, label: string, disabled: boolean) {
  if (commandId === undefined) {
    return undefined;
  }
  const binding = scrollBinding(commandId, label);
  return disabled ? disableBindings([binding]) : Object.freeze([binding]);
}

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

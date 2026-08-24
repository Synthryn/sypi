import type { MenuController } from "@sytui/controllers";
import { View as NativeView, type UIElement } from "@sytui/jsx";

import {
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withRole,
  withRelationships,
  withSelection,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  cleanProps,
  collectionActionId,
  collectionItemKeys,
  dismissBindings,
  sameKey,
  scopedNodeId,
  scopedView,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionLine } from "./selection.ts";
import type { CatalogueComponent, MenuItem, MenuProps } from "./component-types.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

/** A keyboard- and pointer-navigable menu surface. */
export const Menu: CatalogueComponent<MenuProps> = (props: MenuProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    emptyLabel = "no menu items",
    loading = false,
    label = "menu",
    navigation = true,
    controller,
    selectCommandId = "menu.select",
    closeCommandId = "menu.close",
    role = "menu",
    className: sourceClassName,
    bindings,
    ...rest
  } = props;
  const selection = matchingMenuSelection(controller, items);
  const activeIndex = loading ? -1 : activeTabIndex(items, selectedId, selection?.activeIndex);
  const surfaceDisabled =
    loading || menuItemsDisabled(items) || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const itemKeys = collectionItemKeys(items.map((item) => item.id));
  const itemChildren = items.map((item, index) => {
    const disabled = surfaceDisabled || item.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId)));
    const isActive = !disabled && index === activeIndex;
    return scopedView(
      cleanProps({
        label: item.label,
        children: [
          selected ? selectionLine(item.label) : Text({ text: item.label }),
          ...(item.description === undefined
            ? []
            : [Text({ text: item.description, tone: "muted" })]),
        ],
        style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
          disabled,
          focusable: isActive,
        }),
        semantics: withRole(
          withSelection(
            withRelationships(
              item.description === undefined ? undefined : { description: item.description },
              rest.id === undefined ? [] : [rest.id],
            ),
            selected,
            disabled,
          ),
          role === "listbox" ? "option" : "menuitem",
          item.label,
        ),
        bindings: [
          ...(isActive && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            item.commandId ?? selectCommandId,
            `select ${item.label}`,
            disabled,
            ["Enter", " "],
            collectionActionId(rest.id, "menu-item", itemKeys[index], index),
          ),
          ...(navigation && isActive && items.some((candidate) => candidate.disabled !== true)
            ? selectionNavigationBindings(label, disabled)
            : []),
          ...(isActive ? dismissBindings(closeCommandId, `close ${label}`) : []),
        ],
      }),
      rest.id,
      "menu-item",
      itemKeys[index],
      index,
    );
  });
  const visibleChildren = loading
    ? [Text({ text: "loading...", tone: "muted" })]
    : itemChildren.length === 0
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : itemChildren;
  return NativeView(
    cleanProps({
      ...rest,
      label,
      children: [...visibleChildren, ...(children === undefined ? [] : [children])],
      className: mergeUIClassName(
        rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-menu"] : undefined,
        sourceClassName,
      ),
      style: mergeInteraction(mergeLayout(rest.style, { direction: "column", overflow: "clip" }), {
        disabled: surfaceDisabled,
        focusable: false,
      }),
      semantics: withRole(
        withRelationships(
          withDisabled(
            {
              ...rest.semantics,
              value:
                rest.semantics?.value ??
                (loading ? "loading..." : (items[activeIndex]?.label ?? emptyLabel)),
              ...(loading && rest.semantics?.description === undefined
                ? { description: "menu items are loading" }
                : {}),
            },
            surfaceDisabled,
          ),
          loading
            ? []
            : items
                .map((item, index) => scopedNodeId(rest.id, "menu-item", itemKeys[index], index))
                .filter((id): id is NonNullable<typeof id> => id !== undefined),
        ),
        role,
        label,
      ),
    }),
  );
};

export type { MenuItem, MenuProps };

function menuItemsDisabled(items: readonly MenuItem[]): boolean {
  return items.every((item) => item.disabled === true);
}

function matchingMenuSelection(
  controller: MenuController | undefined,
  items: readonly MenuItem[],
): ReturnType<typeof matchingSelectionSnapshot> {
  return controller === undefined
    ? undefined
    : matchingSelectionSnapshot(
        controller.snapshot,
        items.map((item) => item.id),
      );
}

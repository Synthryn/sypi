import type { MenuController } from "@sytui/controllers";
import { View as NativeView, type UIElement } from "@sytui/jsx";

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
  dismissBindings,
  sameKey,
  selectionNavigationBindings,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionLine } from "./selection.ts";
import type { MenuItem, MenuProps } from "./component-types.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";

/** A keyboard- and pointer-navigable menu surface. */
export const Menu = (props: MenuProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    emptyLabel = "no menu items",
    label = "menu",
    navigation = true,
    controller,
    selectCommandId = "menu.select",
    closeCommandId = "menu.close",
    bindings,
    ...rest
  } = props;
  const selection = matchingMenuSelection(controller, items);
  const activeIndex = activeTabIndex(items, selectedId, selection?.activeIndex);
  const active = activeIndex < 0 ? undefined : items[activeIndex];
  const enabledCount = items.reduce((count, item) => count + (item.disabled === true ? 0 : 1), 0);
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const itemChildren = items.map((item, index) => {
    const disabled = surfaceDisabled || item.disabled === true;
    const selected =
      !disabled &&
      (selection?.selectedIndices.includes(index) ??
        (selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId)));
    const isActive = !disabled && index === activeIndex;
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
          focusable: isActive,
        }),
        semantics: withRole(
          withSelection(
            item.description === undefined ? undefined : { description: item.description },
            selected,
            disabled,
          ),
          "menuitem",
          item.label,
        ),
        bindings: [
          ...(isActive && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            item.commandId ?? selectCommandId,
            `select ${item.label}`,
            disabled,
            ["Enter", " "],
            item.id,
          ),
          ...(navigation && isActive && enabledCount > 0
            ? selectionNavigationBindings(label, disabled)
            : []),
          ...(isActive ? dismissBindings(closeCommandId, `close ${label}`) : []),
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
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? active?.label ?? emptyLabel,
        },
        "menu",
        label,
      ),
    }),
  );
};

export type { MenuItem, MenuProps };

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

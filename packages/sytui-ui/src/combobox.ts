import type { ComboboxController } from "@sytui/controllers";
import {
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UIElement,
  type UIKey,
  type StyleClassName,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, cleanProps } from "./component-utils.ts";
import { Input } from "./controls.ts";
import { Menu } from "./menu.ts";
import { Popover } from "./overlays.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import type { ComboboxProps, MenuItem } from "./component-types.ts";

const MAX_COMBOBOX_TEXT_LENGTH = 4_096;

/** A controlled query input paired with a keyboard- and pointer-safe menu. */
export const Combobox = (props: ComboboxProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    query: sourceQuery = "",
    open = false,
    placeholder = "type to filter",
    emptyLabel = "no matches",
    label = "combobox",
    disabled = false,
    controller,
    openCommandId = "combobox.open",
    closeCommandId = "combobox.close",
    selectCommandId = "combobox.select",
    bindings,
    className,
    id,
    semantics,
    style,
  } = props;
  const query = boundedText(controller?.snapshot.query ?? sourceQuery);
  const unavailable = isDisabled(disabled, style);
  const expanded = (controller?.snapshot.open ?? open) && !unavailable;
  const selectedIdFromController = selectedItemId(controller);
  const effectiveSelectedId = selectedId ?? selectedIdFromController;
  const selected = items.find((item) => sameKey(item.id, effectiveSelectedId));
  const visibleItems = filterItems(items, query).map((item) => ({
    ...item,
    commandId: item.commandId ?? selectCommandId,
  }));
  const visibleController = controllerForItems(controller, visibleItems);
  const displayValue = query.length > 0 ? query : (selected?.label ?? "");
  const inputBindings =
    bindings ??
    comboboxInputBindings(expanded ? closeCommandId : openCommandId, expanded, unavailable);
  const input = renderInput({
    className,
    id,
    label,
    value: displayValue,
    placeholder,
    disabled: unavailable,
    expanded,
    bindings: inputBindings,
    semantics,
    style,
  });
  const menu = Menu({
    id: suffixedId(id, "menu"),
    label: `${label} options`,
    items: visibleItems,
    selectedId: effectiveSelectedId,
    controller: visibleController,
    emptyLabel,
    role: "listbox",
    selectCommandId,
    closeCommandId,
    style: { layout: { direction: "column", overflow: "scroll" } },
  });
  const popover = renderPopover({
    id,
    label,
    menu,
    expanded,
    closeCommandId,
  });
  const rootChildren: UIChild[] = [input, popover];
  if (children !== undefined) rootChildren.push(children);
  return NativeView(
    cleanProps({
      className,
      id,
      children: rootChildren,
      label,
      style: mergeLayout(style, { direction: "column", overflow: "clip" }),
      semantics: withRole(
        {
          ...semantics,
          value: semantics?.value ?? ((selected?.label ?? displayValue) || emptyLabel),
          state: { ...semantics?.state, disabled: unavailable, expanded },
        },
        "combobox",
        label,
      ),
    }),
  );
};

export type { ComboboxProps };

function renderInput(options: {
  readonly className: StyleClassName | undefined;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly expanded: boolean;
  readonly bindings: readonly UIActionBinding[];
  readonly semantics: ComboboxProps["semantics"];
  readonly style: ComboboxProps["style"];
}): UIElement {
  return Input({
    className: options.className,
    id: suffixedId(options.id, "input"),
    label: options.label,
    value: options.value,
    placeholder: options.placeholder,
    disabled: options.disabled,
    bindings: options.bindings,
    semantics: withRole(
      withValue(
        {
          ...options.semantics,
          state: {
            ...options.semantics?.state,
            disabled: options.disabled,
            expanded: options.expanded,
          },
        },
        options.value,
      ),
      "textbox",
      options.label,
    ),
    style: mergeLayout(options.style, { width: fraction(1), overflow: "clip" }),
  });
}

function isDisabled(disabled: boolean, style: ComboboxProps["style"]): boolean {
  return disabled || style?.interaction?.disabled === true;
}

function renderPopover(options: {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly menu: UIElement;
  readonly expanded: boolean;
  readonly closeCommandId: string;
}): UIElement {
  const panel = NativeView(
    cleanProps({
      id: suffixedId(options.id, "panel"),
      label: `${options.label} option panel`,
      children: options.menu,
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled: !options.expanded,
        focusable: false,
      }),
    }),
  );
  const backdrop = closeSurface({
    id: suffixedId(options.id, "close"),
    label: options.label,
    commandId: options.closeCommandId,
    disabled: !options.expanded,
  });
  return Popover({
    id: suffixedId(options.id, "popover"),
    label: `${options.label} options`,
    description: `choose a value for ${options.label}`,
    open: options.expanded,
    dismissible: true,
    closeCommandId: options.closeCommandId,
    anchorId: suffixedId(options.id, "input"),
    role: "listbox",
    layer: "popover",
    style: {
      layout: {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "percent", basisPoints: 10_000 },
        overflow: "clip",
      },
    },
    children: [panel, backdrop],
  });
}

function selectedItemId(controller: ComboboxController | undefined): UIKey | undefined {
  if (controller === undefined) return undefined;
  const index = controller.snapshot.selectedIndices[0];
  return index === undefined ? undefined : controller.snapshot.items[index]?.id;
}

function controllerForItems(
  controller: ComboboxController | undefined,
  items: readonly MenuItem[],
): ComboboxController | undefined {
  if (controller === undefined || controller.snapshot.items.length !== items.length)
    return undefined;
  for (let index = 0; index < items.length; index += 1) {
    if (controller.snapshot.items[index]?.id !== String(items[index]?.id)) return undefined;
  }
  return controller;
}

function filterItems(items: readonly MenuItem[], query: string): readonly MenuItem[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return items;
  return items.filter((item) => {
    const haystack = `${item.label} ${item.description ?? ""}`.toLowerCase();
    return haystack.includes(normalized);
  });
}

function sameKey(left: UIKey, right: UIKey | undefined): boolean {
  return right !== undefined && String(left) === String(right);
}

function boundedText(value: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ");
  if (normalized.length <= MAX_COMBOBOX_TEXT_LENGTH) return normalized;
  return Array.from(normalized).slice(0, MAX_COMBOBOX_TEXT_LENGTH).join("");
}

function comboboxInputBindings(
  commandId: string,
  expanded: boolean,
  disabled: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: expanded ? "close combobox" : "open combobox",
      disabled,
      keyboardRoutes: Object.freeze(
        expanded
          ? [{ keys: ["Escape"] }, { keys: ["ArrowDown"] }, { keys: ["ArrowUp"] }]
          : [{ keys: ["Enter"] }, { keys: [" "] }, { keys: ["ArrowDown"] }, { keys: ["ArrowUp"] }],
      ),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
    ...actionBindings("combobox.clear", "clear combobox", disabled, ["Control+U"]),
  ]);
}

function closeSurface(options: {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly commandId: string;
  readonly disabled: boolean;
}): UIElement {
  const closeLabel = `close ${options.label}`;
  const bindings: readonly UIActionBinding[] = Object.freeze([
    createActionBinding({
      commandId: options.commandId,
      title: closeLabel,
      disabled: options.disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "activate" as const, button: "primary" as const }),
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
      ]),
    }),
  ]);
  const layout = mergeLayout(undefined, {
    direction: "column",
    width: fraction(1),
    height: { kind: "percent", basisPoints: 10_000 },
  });
  return NativeView(
    cleanProps({
      id: options.id,
      label: closeLabel,
      children: "",
      style: {
        ...mergeInteraction(layout, { disabled: options.disabled, focusable: false }),
        interaction: {
          ...mergeInteraction(layout, { disabled: options.disabled, focusable: false }).interaction,
          pointerEvents: "auto",
        },
      },
      semantics: withRole({ state: { disabled: options.disabled } }, "region", closeLabel),
      bindings,
    }),
  );
}

import type { ComboboxController } from "@sytui/controllers";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UIElement,
  type UIKey,
  type StyleClassName,
  type UISemantics,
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
import { FailureState } from "./states.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import type { CatalogueComponent, ComboboxProps, MenuItem } from "./component-types.ts";

const MAX_COMBOBOX_TEXT_LENGTH = 4_096;

/** A controlled query input paired with a keyboard- and pointer-safe menu. */
export const Combobox: CatalogueComponent<ComboboxProps> = (props: ComboboxProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    query: sourceQuery = "",
    open = false,
    placeholder = "type to filter",
    emptyLabel = "no matches",
    loading = false,
    error,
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
  const normalizedError = normalizeError(error);
  const styledDisabled = isDisabled(disabled, style);
  const unavailable = styledDisabled || loading;
  const expanded = (controller?.snapshot.open ?? open) && !styledDisabled;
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
    error: normalizedError,
  });
  const menu = Menu({
    id: suffixedId(id, "menu"),
    label: `${label} options`,
    items: visibleItems,
    selectedId: effectiveSelectedId,
    controller: visibleController,
    emptyLabel,
    role: "listbox",
    loading,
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
    loading,
  });
  return NativeView(
    cleanProps({
      className,
      id,
      children: comboboxChildren({
        input,
        popover,
        error: normalizedError,
        id,
        label,
        children,
      }),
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
  readonly error: string | undefined;
}): UIElement {
  return Input({
    className: options.className,
    id: suffixedId(options.id, "input"),
    label: options.label,
    value: options.value,
    placeholder: options.placeholder,
    disabled: options.disabled,
    bindings: options.bindings,
    semantics: inputSemantics(options),
    style: mergeLayout(options.style, { width: fraction(1), overflow: "clip" }),
  });
}

function comboboxChildren(options: {
  readonly input: UIElement;
  readonly popover: UIElement;
  readonly error: string | undefined;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly children: UIChild | undefined;
}): readonly UIChild[] {
  const children: UIChild[] = [options.input, options.popover];
  if (options.error !== undefined) {
    children.push(
      FailureState({
        id: suffixedId(options.id, "error"),
        label: `${options.label} error`,
        message: options.error,
      }),
    );
  }
  if (options.children !== undefined) children.push(options.children);
  return children;
}

function inputSemantics(options: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly expanded: boolean;
  readonly semantics: ComboboxProps["semantics"];
  readonly error: string | undefined;
}): UISemantics {
  const description = inputDescription(options.semantics, options.error);
  return withRole(
    withValue(
      {
        ...options.semantics,
        ...(description === undefined ? {} : { description }),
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
  );
}

function inputDescription(
  semantics: ComboboxProps["semantics"],
  error: string | undefined,
): string | undefined {
  if (error === undefined) return semantics?.description;
  if (semantics?.description === undefined) return `error: ${error}`;
  return `${semantics.description}; error: ${error}`;
}

function normalizeError(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value).trim();
  return normalized.length === 0 ? undefined : normalized;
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
  readonly loading: boolean;
}): UIElement {
  const anchorId = suffixedId(options.id, "input");
  const panel = NativeOverlay(
    cleanProps({
      id: suffixedId(options.id, "panel"),
      layer: "popover",
      label: `${options.label} option panel`,
      children: options.menu,
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled: !options.expanded,
        focusable: false,
      }),
      semantics: {
        name: `${options.label} option panel`,
        relationships: anchorId === undefined ? [] : [anchorId],
        role: "region",
      },
    }),
  );
  const backdrop = closeSurface({
    id: suffixedId(options.id, "close"),
    label: options.label,
    commandId: options.closeCommandId,
    disabled: !options.expanded || options.loading,
  });
  return Popover({
    id: suffixedId(options.id, "popover"),
    label: `${options.label} options`,
    description: `choose a value for ${options.label}`,
    open: options.expanded,
    dismissible: !options.loading,
    closeCommandId: options.closeCommandId,
    anchorId,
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

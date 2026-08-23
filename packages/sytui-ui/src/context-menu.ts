import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withExpanded,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Menu } from "./menu.ts";
import { Popover } from "./overlays.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import type { CatalogueComponent, ContextMenuProps } from "./component-types.ts";

/** A controlled context-triggered menu with secondary-click parity. */
export const ContextMenu: CatalogueComponent<ContextMenuProps> = (
  props: ContextMenuProps,
): UIElement => {
  const {
    children,
    items,
    selectedId,
    open = false,
    emptyLabel = "no menu items",
    loading = false,
    label = "context menu",
    anchorId,
    controller,
    openCommandId = "context-menu.open",
    closeCommandId = "context-menu.close",
    selectCommandId = "context-menu.select",
    bindings,
    id,
    semantics,
    style,
    ...rest
  } = props;
  const styledDisabled = style?.interaction?.disabled === true;
  const disabled = styledDisabled || loading;
  const expanded = (controller?.snapshot.open ?? open) && !styledDisabled;
  const triggerBindings = bindings ?? contextTriggerBindings(openCommandId, disabled, label);
  const trigger =
    children === undefined
      ? undefined
      : NativeView(
          cleanProps({
            id: suffixedId(id, "trigger"),
            label,
            children,
            style: mergeInteraction(
              mergeLayout(undefined, { direction: "column", overflow: "clip" }),
              { disabled, focusable: !disabled },
            ),
            semantics: withRole(
              withExpanded({ ...semantics, state: { ...semantics?.state, disabled } }, expanded),
              "button",
              label,
            ),
            bindings: disabled
              ? triggerBindings.map((binding) => ({ ...binding, disabled: true }))
              : triggerBindings,
          }),
        );
  const menu = Menu({
    id: suffixedId(id, "menu"),
    label,
    items: items.map((item) => ({
      ...item,
      commandId: item.commandId ?? selectCommandId,
    })),
    selectedId,
    loading,
    controller,
    emptyLabel,
    closeCommandId,
  });
  const panelAnchorId = anchorId ?? suffixedId(id, "trigger");
  const panel = contextMenuPanel({
    anchorId: panelAnchorId,
    disabled: !expanded,
    id: suffixedId(id, "panel"),
    label,
    menu,
  });
  const backdrop = closeSurface({
    id: suffixedId(id, "close"),
    label,
    commandId: closeCommandId,
    disabled: !expanded || loading,
  });
  const popover = Popover({
    id: suffixedId(id, "popover"),
    label,
    description: `actions for ${label}`,
    open: expanded,
    dismissible: !loading,
    closeCommandId,
    anchorId: panelAnchorId,
    role: "menu",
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
  const rootChildren: UIChild[] = [];
  if (trigger !== undefined) rootChildren.push(trigger);
  rootChildren.push(popover);
  return NativeView(
    cleanProps({
      ...rest,
      id,
      label,
      children: rootChildren,
      style: mergeInteraction(mergeLayout(style, { direction: "column", overflow: "clip" }), {
        disabled,
        focusable: false,
      }),
      semantics: withRole(
        { ...semantics, state: { ...semantics?.state, disabled, expanded } },
        "region",
        label,
      ),
    }),
  );
};

export type { ContextMenuProps };

function contextMenuPanel(options: {
  readonly anchorId: UIKey | undefined;
  readonly disabled: boolean;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly menu: UIElement;
}): UIElement {
  const panelLabel = `${options.label} panel`;
  return NativeOverlay(
    cleanProps({
      id: options.id,
      layer: "popover",
      label: panelLabel,
      children: options.menu,
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled: options.disabled,
        focusable: false,
      }),
      semantics: withRole(
        options.anchorId === undefined ? {} : { relationships: [options.anchorId] },
        "region",
        panelLabel,
      ),
    }),
  );
}

function contextTriggerBindings(
  commandId: string,
  disabled: boolean,
  label: string,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: `open ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ContextMenu"]) }),
        Object.freeze({ keys: Object.freeze(["Shift+F10"]) }),
      ]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
        Object.freeze({ gesture: "activate" as const, button: "primary" as const }),
      ]),
    }),
  ]);
}

function closeSurface(options: {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly commandId: string;
  readonly disabled: boolean;
}): UIElement {
  const closeLabel = `close ${options.label}`;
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
      bindings: [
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
      ],
    }),
  );
}

import {
  Button,
  Editor,
  Focusable,
  Input,
  List,
  Navbar,
  Panel,
  Popover,
  Sidebar,
  Stack,
  Table,
  Tabs,
  Text,
  type StackProps,
} from "./components.ts";
import { ScrollArea } from "./scroll-area.ts";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIProps,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type { DialogController } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";

export { createActionBinding, createActionRegistry, UIActionRegistry } from "./actions.ts";
export type {
  ActionBindingOptions,
  UIActionContext,
  UIActionDispatch,
  UIActionError,
  UIActionErrorCode,
  UIActionHandler,
  UIActionInput,
  UIActionRegistryOptions,
  UIActionResult,
} from "./actions.ts";
export {
  dispatchControllerAction,
  matchingSelectionSnapshot,
  selectionIndexForAction,
} from "./controllers.ts";
export type { ControllerActionOptions } from "./controllers.ts";
export {
  DialogController,
  ListController,
  SelectionController,
  TableController,
  TabsController,
  TextInputController,
  VirtualizationController,
} from "./controllers.ts";
export type {
  Controller,
  ControllerDispatch,
  ControllerInput,
  ControllerResult,
  ControllerSnapshot,
  DialogSnapshot,
  SelectionSnapshot,
  TextInputSnapshot,
  VirtualizationSnapshot,
} from "./controllers.ts";

export {
  Button,
  Editor,
  Focusable,
  Input,
  List,
  Navbar,
  Panel,
  Popover,
  Sidebar,
  ScrollArea,
  Stack,
  Table,
  Tabs,
  Text,
};
export type {
  ButtonProps,
  EditorProps,
  FocusableProps,
  InputProps,
  ListItem,
  ListProps,
  NavbarProps,
  PanelProps,
  PopoverProps,
  PopoverRole,
  SidebarProps,
  StackProps,
  TabItem,
  TableCell,
  TableColumn,
  TableProps,
  TableRow,
  TabsProps,
  TextProps,
} from "./components.ts";
export type { ScrollAreaProps } from "./scroll-area.ts";

/** A neutral layout surface for composing application-owned primitives. */
export interface BoxProps extends UICommonProps {
  readonly label?: string;
}

/** A vertical `Stack` with a fixed direction that cannot be overridden. */
export type ColumnProps = Omit<StackProps, "direction">;

/** A horizontal `Stack` with a fixed direction that cannot be overridden. */
export type RowProps = Omit<StackProps, "direction">;

export interface DialogProps extends UICommonProps {
  /** Accessible name used when `semantics.name` is not supplied. */
  readonly label?: string;
  /** Optional accessible description for the dialog surface. */
  readonly description?: string;
  /** Layer assigned to the overlay; modal is the safe default. */
  readonly layer?: "chrome" | "popover" | "modal" | "system";
  /** Adds the standard Escape/secondary-click dismissal binding. */
  readonly dismissible?: boolean;
  /** Whether the dialog is visible when no controller supplies lifecycle state. */
  readonly open?: boolean;
  /** Optional headless dialog lifecycle state. */
  readonly controller?: DialogController;
}

/**
 * Creates a plain view without imposing a role or interaction behavior.
 * Use `Box` when a component needs a stable layout boundary but no visual
 * policy of its own.
 */
export const Box = (props: BoxProps): UIElement => {
  const { children, label, ...rest } = props;
  return NativeView(cleanProps({ ...rest, children, label }));
};

/** Creates a column stack without requiring a direction prop at each callsite. */
export const Column = (props: ColumnProps): UIElement => Stack({ ...props, direction: "column" });

/** Creates a row stack without requiring a direction prop at each callsite. */
export const Row = (props: RowProps): UIElement => Stack({ ...props, direction: "row" });

/**
 * Creates a modal-capable overlay with a stable dialog role. Dismissal is
 * opt-in so applications can choose whether Escape and secondary-click are
 * commands for their own dialog lifecycle.
 */
export const Dialog = (props: DialogProps): UIElement => {
  const {
    children,
    label = "dialog",
    description,
    layer = "modal",
    dismissible = false,
    open = true,
    controller,
    bindings,
    ...rest
  } = props;
  if (!(controller?.snapshot.open ?? open)) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        semantics: undefined,
        bindings: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  return NativeOverlay(
    cleanProps({
      ...rest,
      children,
      layer,
      style: mergeDialogStyle(rest.style),
      semantics: dialogSemantics(rest.semantics, label, description),
      bindings: bindings ?? (dismissible ? dialogBindings() : undefined),
    }),
  );
};

/** Public authoring types needed by third-party component libraries. */
export type { UIActionBinding, UICommonProps, UIElement, UIProps, UISemantics, UIStyle };

function mergeDialogStyle(style: UIStyle | undefined): UIStyle {
  return {
    ...style,
    layout: { ...style?.layout, direction: "column" },
    interaction: { ...style?.interaction, focusable: true },
  };
}

function closedOverlayStyle(): UIStyle {
  return {
    layout: {
      direction: "column",
      width: { kind: "cells", value: 0 },
      height: { kind: "cells", value: 0 },
      gap: 0,
      padding: 0,
      overflow: "clip",
    },
    interaction: { disabled: true, focusable: false, pointerEvents: "none" },
  };
}

function dialogSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
): UISemantics {
  return Object.freeze({
    role: "dialog",
    name: source?.name ?? label,
    ...(description === undefined && source?.description === undefined
      ? {}
      : { description: description ?? source?.description }),
    ...(source?.value === undefined ? {} : { value: source.value }),
    ...(source?.relationships === undefined ? {} : { relationships: source.relationships }),
    ...(source?.live === undefined ? {} : { live: source.live }),
    ...(source?.sensitive === undefined ? {} : { sensitive: source.sensitive }),
    ...(source?.state === undefined ? {} : { state: source.state }),
  });
}

function dialogBindings(): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId: "dialog.close",
      title: "close dialog",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ]);
}

function cleanProps(props: Readonly<Record<string, unknown>>): UIProps {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

import {
  createViewportElement,
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { createActionBinding } from "../actions.ts";
import type { CatalogueComponent } from "../component-types.ts";
import { Button, Text } from "../controls.ts";
import { Navbar, Panel, Sidebar, Stack } from "../layout.ts";
import { Popover } from "../overlays.ts";
import { cleanProps } from "../component-utils.ts";
import { withRelationships } from "../component-helpers.ts";
import { StatusBar } from "./status.ts";
import {
  boundedColumns,
  boundedSidebarWidth,
  narrowDrawerWidth,
  responsiveMode,
  shellSemantics,
  suffixedId,
} from "./shell-policy.ts";

export interface AppShellProps extends UICommonProps {
  /** Explicit width, or `auto` to let the renderer provide its live viewport. */
  readonly columns?: number | "auto";
  readonly label?: string;
  readonly navbar?: UIChild;
  readonly navbarLabel?: string;
  readonly sidebar?: UIChild;
  readonly sidebarLabel?: string;
  readonly sidebarWidth?: number;
  readonly sidebarNarrowMode?: "drawer" | "stack";
  readonly sidebarOpen?: boolean;
  readonly sidebarToggleCommandId?: string;
  readonly sidebarCloseCommandId?: string;
  readonly contentLabel?: string;
  readonly statusBar?: UIChild;
  readonly statusBarLabel?: string;
}

/**
 * Composes the catalogue's application landmarks without owning application
 * state. Narrow drawer visibility is controlled by the caller and its command
 * registry, so the component remains usable with any state model.
 */
export const AppShell: CatalogueComponent<AppShellProps> = (props: AppShellProps): UIElement => {
  const columns = props.columns;
  if (columns === undefined || columns === "auto") {
    return createViewportElement(
      ({ viewport }) => renderAppShell({ ...props, columns: viewport.columns }),
      responsiveChildren(props),
    );
  }
  return renderAppShell({ ...props, columns });
};

function renderAppShell(props: AppShellProps & { readonly columns: number }): UIElement {
  const {
    children,
    columns,
    label = "application",
    navbar,
    navbarLabel = "navigation",
    sidebar,
    sidebarLabel = "sidebar",
    sidebarWidth = 24,
    sidebarNarrowMode = "drawer",
    sidebarOpen = false,
    sidebarToggleCommandId = "shell.sidebar.toggle",
    sidebarCloseCommandId = "shell.sidebar.close",
    contentLabel = "main content",
    statusBar,
    statusBarLabel = "status",
    id,
    semantics: sourceSemantics,
    ...rest
  } = props;
  const safeColumns = boundedColumns(columns);
  const narrow = responsiveMode(safeColumns) === "narrow";
  const safeSidebarWidth = Math.min(safeColumns, boundedSidebarWidth(sidebarWidth));
  const navigationWidth =
    narrow && sidebarNarrowMode === "drawer"
      ? narrowDrawerWidth(safeColumns, safeSidebarWidth)
      : safeSidebarWidth;
  const navigation =
    sidebar === undefined
      ? undefined
      : Sidebar({
          id: suffixedId(id, "sidebar"),
          label: sidebarLabel,
          width: navigationWidth,
          children: sidebar,
        });
  const content = Panel({
    id: suffixedId(id, "content"),
    label: contentLabel,
    children,
    style: { layout: { width: { kind: "fraction", weight: 1 } } },
  });
  const body =
    navigation === undefined
      ? content
      : narrow && sidebarNarrowMode === "drawer"
        ? narrowDrawerBody({
            id,
            navigation,
            content,
            label: sidebarLabel,
            open: sidebarOpen,
            toggleCommandId: sidebarToggleCommandId,
            closeCommandId: sidebarCloseCommandId,
          })
        : Stack({
            id: suffixedId(id, "body"),
            direction: narrow ? "column" : "row",
            children: [navigation, content],
            style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
          });
  const chrome =
    navbar === undefined
      ? undefined
      : Navbar({
          id: suffixedId(id, "navbar"),
          columns: safeColumns,
          label: navbarLabel,
          children: navbar,
          style: { layout: { overflow: "scroll" } },
        });
  const footer =
    statusBar === undefined
      ? undefined
      : StatusBar({ id: suffixedId(id, "status"), label: statusBarLabel, children: statusBar });
  const navigationRelationship =
    navigation === undefined || (narrow && sidebarNarrowMode === "drawer" && !sidebarOpen)
      ? []
      : [suffixedId(id, "sidebar")];
  const rootChildren = [chrome, body, footer].filter(isElement);
  return Stack({
    ...rest,
    id,
    label,
    direction: "column",
    children: rootChildren,
    semantics: {
      ...shellSemantics(sourceSemantics, label),
      ...withRelationships(
        undefined,
        [
          ...(navbar === undefined ? [] : [suffixedId(id, "navbar")]),
          ...navigationRelationship,
          suffixedId(id, "content"),
          ...(statusBar === undefined ? [] : [suffixedId(id, "status")]),
        ].filter(isDefined),
      ),
    },
  });
}

function responsiveChildren(props: AppShellProps): readonly UIChild[] {
  return [props.children, props.navbar, props.sidebar, props.statusBar].filter(isChild);
}

function isChild(value: UIChild | undefined): value is UIChild {
  return value !== undefined;
}

function narrowDrawerBody(options: {
  readonly id: UIKey | undefined;
  readonly navigation: UIElement;
  readonly content: UIElement;
  readonly label: string;
  readonly open: boolean;
  readonly toggleCommandId: string;
  readonly closeCommandId: string;
}): UIElement {
  const toggleLabel = `open ${options.label}`;
  const toggle = Button({
    id: suffixedId(options.id, "sidebar-toggle"),
    label: toggleLabel,
    commandId: options.toggleCommandId,
    semantics: { role: "button", state: { expanded: options.open } },
    children: Text({ text: toggleLabel }),
  });
  const backdrop = NativeView(
    cleanProps({
      label: `close ${options.label}`,
      style: {
        layout: {
          direction: "column",
          width: { kind: "fraction", weight: 1 },
          height: { kind: "percent", basisPoints: 10_000 },
        },
        interaction: { pointerEvents: "auto", focusable: false, disabled: false },
      },
      semantics: { role: "region", name: `close ${options.label}` },
      bindings: [
        createActionBinding({
          commandId: options.closeCommandId,
          title: `close ${options.label}`,
          pointerRoutes: Object.freeze([
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ]),
        }),
      ],
    }),
  );
  const drawer = Popover({
    id: suffixedId(options.id, "sidebar-drawer"),
    label: options.label,
    description: `${options.label} navigation`,
    open: options.open,
    role: "menu",
    layer: "modal",
    dismissible: true,
    closeCommandId: options.closeCommandId,
    style: {
      layout: {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "percent", basisPoints: 10_000 },
      },
    },
    children: [options.navigation, backdrop],
  });
  return Stack({
    id: suffixedId(options.id, "body"),
    direction: "column",
    children: [toggle, options.content, drawer],
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
  });
}

function isElement(value: UIElement | undefined): value is UIElement {
  return value !== undefined;
}

function isDefined<Value>(value: Value | undefined): value is Value {
  return value !== undefined;
}

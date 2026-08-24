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
  boundedRows,
  coalesceShellViewport,
  compactShell,
  boundedSidebarWidth,
  narrowDrawerWidth,
  responsiveMode,
  shellSemantics,
  suffixedId,
} from "./shell-policy.ts";

export interface AppShellProps extends UICommonProps {
  /** Explicit width, or `auto` to let the renderer provide its live viewport. */
  readonly columns?: number | "auto";
  /** Explicit height, or `auto` to use the renderer viewport rows. */
  readonly rows?: number | "auto";
  readonly label?: string;
  readonly navbar?: UIChild;
  readonly navbarLabel?: string;
  /** Optional one-row action strip for narrow terminals and soft keyboards. */
  readonly softCommandBar?: UIChild;
  readonly softCommandBarLabel?: string;
  /** Alias for integrations that call the same strip a command bar. */
  readonly commandBar?: UIChild;
  readonly commandBarLabel?: string;
  /** Optional one-row keyboard legend kept below the primary shell actions. */
  readonly legend?: UIChild;
  readonly legendLabel?: string;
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
  const rows = props.rows;
  if (columns === undefined || columns === "auto" || rows === "auto") {
    let previousViewport: { readonly columns: number; readonly rows: number } | undefined;
    let previousElement: UIElement | undefined;
    return createViewportElement(({ viewport }) => {
      const nextViewport = coalesceShellViewport(previousViewport, {
        columns: columns === undefined || columns === "auto" ? viewport.columns : columns,
        rows: rows === undefined || rows === "auto" ? viewport.rows : rows,
      });
      if (
        previousElement !== undefined &&
        previousViewport?.columns === nextViewport.columns &&
        previousViewport.rows === nextViewport.rows
      ) {
        return previousElement;
      }
      previousViewport = nextViewport;
      previousElement = renderAppShell({
        ...props,
        columns: nextViewport.columns,
        rows: nextViewport.rows,
      });
      return previousElement;
    }, responsiveChildren(props));
  }
  return renderAppShell({ ...props, columns, rows });
};

function renderAppShell(props: AppShellProps & { readonly columns: number }): UIElement {
  const {
    children,
    columns,
    rows,
    label = "application",
    navbar,
    navbarLabel = "navigation",
    softCommandBar,
    softCommandBarLabel = "commands",
    commandBar,
    commandBarLabel,
    legend,
    legendLabel = "shortcuts",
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
  const safeRows = boundedRows(rows);
  const narrow = responsiveMode(safeColumns) === "narrow";
  const compact = compactShell(safeColumns, safeRows);
  // At one or two rows, preserving the application body is more useful than
  // mounting a navigation drawer whose own toggle would consume that row.
  const compactBodyOnly = compact && safeRows <= 2;
  const actionBar = softCommandBar ?? commandBar;
  const actionBarLabel =
    softCommandBar === undefined ? (commandBarLabel ?? "commands") : softCommandBarLabel;
  const safeSidebarWidth = Math.min(safeColumns, boundedSidebarWidth(sidebarWidth));
  const navigationWidth =
    narrow && sidebarNarrowMode === "drawer"
      ? narrowDrawerWidth(safeColumns, safeSidebarWidth)
      : safeSidebarWidth;
  const navigation = compactBodyOnly
    ? undefined
    : createNavigation(sidebar, sidebarLabel, navigationWidth, id);
  const content = Panel({
    id: suffixedId(id, "content"),
    label: contentLabel,
    children,
    style: { layout: { width: { kind: "fraction", weight: 1 } } },
  });
  const commandBarElement = createCommandBar(actionBar, actionBarLabel, id);
  const legendElement = createLegend(legend, legendLabel, id);
  const body = createShellBody({
    id,
    navigation,
    content,
    narrow,
    sidebarNarrowMode,
    sidebarLabel,
    sidebarOpen,
    sidebarToggleCommandId,
    sidebarCloseCommandId,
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
  const chromeAdmission = resolveShellChromeAdmission(
    compact,
    safeRows,
    commandBarElement,
    chrome,
    legendElement,
    footer,
  );
  const rootChildren = shellChildren(
    compact,
    chromeAdmission,
    commandBarElement,
    chrome,
    body,
    legendElement,
    footer,
  );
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
        shellRelationships(id, chromeAdmission, navigation, narrow, sidebarNarrowMode, sidebarOpen),
      ),
    },
  });
}

function createNavigation(
  sidebar: UIChild | undefined,
  label: string,
  width: number,
  id: UIKey | undefined,
): UIElement | undefined {
  return sidebar === undefined
    ? undefined
    : Sidebar({ id: suffixedId(id, "sidebar"), label, width, children: sidebar });
}

function createCommandBar(
  children: UIChild | undefined,
  label: string,
  id: UIKey | undefined,
): UIElement | undefined {
  if (children === undefined) return undefined;
  return NativeView(
    cleanProps({
      id: suffixedId(id, "soft-command-bar"),
      label,
      children,
      style: {
        layout: {
          direction: "row",
          width: { kind: "percent", basisPoints: 10_000 },
          height: { kind: "cells", value: 1 },
          overflow: "scroll",
        },
        interaction: { focusable: false, disabled: false },
      },
      semantics: { role: "toolbar", name: label },
    }),
  );
}

function createLegend(
  children: UIChild | undefined,
  label: string,
  id: UIKey | undefined,
): UIElement | undefined {
  if (children === undefined) return undefined;
  return NativeView(
    cleanProps({
      id: suffixedId(id, "legend"),
      label,
      children,
      style: {
        layout: {
          direction: "row",
          width: { kind: "percent", basisPoints: 10_000 },
          height: { kind: "cells", value: 1 },
          overflow: "scroll",
        },
        interaction: { focusable: false, disabled: false },
      },
      semantics: { role: "status", name: label },
    }),
  );
}

function createShellBody(options: {
  readonly id: UIKey | undefined;
  readonly navigation: UIElement | undefined;
  readonly content: UIElement;
  readonly narrow: boolean;
  readonly sidebarNarrowMode: "drawer" | "stack";
  readonly sidebarLabel: string;
  readonly sidebarOpen: boolean;
  readonly sidebarToggleCommandId: string;
  readonly sidebarCloseCommandId: string;
}): UIElement {
  if (options.navigation === undefined) return options.content;
  if (options.narrow && options.sidebarNarrowMode === "drawer") {
    return narrowDrawerBody({
      id: options.id,
      navigation: options.navigation,
      content: options.content,
      label: options.sidebarLabel,
      open: options.sidebarOpen,
      toggleCommandId: options.sidebarToggleCommandId,
      closeCommandId: options.sidebarCloseCommandId,
    });
  }
  return Stack({
    id: suffixedId(options.id, "body"),
    direction: options.narrow ? "column" : "row",
    children: [options.navigation, options.content],
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
  });
}

function shellChildren(
  compact: boolean,
  admission: ShellChromeAdmission,
  commandBar: UIElement | undefined,
  navbar: UIElement | undefined,
  body: UIElement,
  legend: UIElement | undefined,
  footer: UIElement | undefined,
): readonly UIElement[] {
  if (!compact) return [commandBar, navbar, body, legend, footer].filter(isElement);
  return [
    admission.commandBar ? commandBar : undefined,
    !admission.commandBar && admission.navbar ? navbar : undefined,
    body,
    admission.commandBar && admission.navbar ? navbar : undefined,
    admission.legend ? legend : undefined,
    admission.status ? footer : undefined,
  ].filter(isElement);
}

interface ShellChromeAdmission {
  readonly commandBar: boolean;
  readonly navbar: boolean;
  readonly legend: boolean;
  readonly status: boolean;
}

function resolveShellChromeAdmission(
  compact: boolean,
  rows: number,
  commandBar: UIElement | undefined,
  navbar: UIElement | undefined,
  legend: UIElement | undefined,
  footer: UIElement | undefined,
): ShellChromeAdmission {
  if (!compact) {
    return {
      commandBar: commandBar !== undefined,
      navbar: navbar !== undefined,
      legend: legend !== undefined,
      status: footer !== undefined,
    };
  }
  // Reserve one row for the body before admitting optional chrome. The
  // shared policy helper intentionally models all slots, but a compact shell
  // must never trade away its primary content for a toolbar or footer.
  let remaining = Math.max(0, boundedRows(rows) - 1);
  const admit = (present: boolean): boolean => {
    if (!present || remaining === 0) return false;
    remaining -= 1;
    return true;
  };
  return {
    commandBar: admit(commandBar !== undefined),
    navbar: admit(navbar !== undefined),
    legend: admit(legend !== undefined),
    status: admit(footer !== undefined),
  };
}

function shellRelationships(
  id: UIKey | undefined,
  admission: ShellChromeAdmission,
  navigation: UIElement | undefined,
  narrow: boolean,
  sidebarNarrowMode: "drawer" | "stack",
  sidebarOpen: boolean,
): readonly UIKey[] {
  const navigationRelationship =
    navigation === undefined || (narrow && sidebarNarrowMode === "drawer" && !sidebarOpen)
      ? []
      : [suffixedId(id, "sidebar")];
  return [
    ...(admission.commandBar ? [suffixedId(id, "soft-command-bar")] : []),
    ...(admission.navbar ? [suffixedId(id, "navbar")] : []),
    ...navigationRelationship,
    suffixedId(id, "content"),
    ...(admission.legend ? [suffixedId(id, "legend")] : []),
    ...(admission.status ? [suffixedId(id, "status")] : []),
  ].filter(isDefined);
}

function responsiveChildren(props: AppShellProps): readonly UIChild[] {
  return [
    props.children,
    props.navbar,
    props.softCommandBar,
    props.commandBar,
    props.legend,
    props.sidebar,
    props.statusBar,
  ].filter(isChild);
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

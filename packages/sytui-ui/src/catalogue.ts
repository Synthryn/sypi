import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import type { ListController, TextInputController } from "@sytui/controllers";
import { cells, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { createActionBinding } from "./actions.ts";
import { cleanProps, sameKey } from "./component-utils.ts";
import { Button, Input, Text } from "./controls.ts";
import { Navbar, Panel, Sidebar, Stack } from "./layout.ts";
import { List, type ListProps } from "./list.ts";
import { Popover } from "./overlays.ts";

const NARROW_COLUMNS = 40;
const DEFAULT_COLUMNS = 80;
const MAX_COLUMNS = 32_768;
const MAX_TREE_ITEMS = 2_048;
const MAX_TREE_DEPTH = 64;

export type CatalogueTone = "default" | "muted" | "accent" | "danger" | "success";

/** A responsive application frame with controlled narrow-screen navigation. */
export interface AppShellProps extends UICommonProps {
  readonly columns?: number;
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
export const AppShell = (props: AppShellProps): UIElement => {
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
  const narrow = safeColumns < NARROW_COLUMNS;
  const navigation =
    sidebar === undefined
      ? undefined
      : Sidebar({
          id: suffixedId(id, "sidebar"),
          label: sidebarLabel,
          width: Math.min(safeColumns, boundedWidth(sidebarWidth)),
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
            children: narrow ? [navigation, content] : [navigation, content],
            style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
          });
  const chrome =
    navbar === undefined
      ? undefined
      : Navbar({
          id: suffixedId(id, "navbar"),
          label: navbarLabel,
          children: navbar,
          style: { layout: { overflow: "scroll" } },
        });
  const footer =
    statusBar === undefined
      ? undefined
      : StatusBar({ id: suffixedId(id, "status"), label: statusBarLabel, children: statusBar });
  const rootChildren = [chrome, body, footer].filter(isElement);
  return Stack({
    ...rest,
    id,
    label,
    direction: "column",
    children: rootChildren,
    semantics: applicationSemantics(sourceSemantics, label),
  });
};

export interface StatusBarItem {
  readonly id: UIKey;
  readonly label: string;
  readonly value?: string | number | bigint;
  readonly description?: string;
  readonly tone?: CatalogueTone;
  readonly commandId?: string;
  readonly disabled?: boolean;
}

export interface StatusBarProps extends UICommonProps {
  readonly items?: readonly StatusBarItem[];
  readonly label?: string;
  readonly separator?: string;
  readonly emptyLabel?: string;
  /** Compact mode retains the value while shortening visual labels. */
  readonly compact?: boolean;
}

/** A one-line live status surface with optional keyboard/mouse actions. */
export const StatusBar = (props: StatusBarProps): UIElement => {
  const {
    children,
    items = [],
    label = "status",
    separator = " | ",
    emptyLabel = "no status",
    compact = false,
    ...rest
  } = props;
  const entries =
    items.length === 0
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : intersperse(
          items.map((item) => statusItem(item, compact)),
          Text({ text: separator, tone: "muted" }),
        );
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? entries : [...entries, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        height: cells(1),
        gap: rest.style?.layout?.gap ?? 1,
        overflow: rest.style?.layout?.overflow ?? "scroll",
      }),
      semantics: statusSemantics(rest.semantics, label, items.length),
    }),
  );
};

export interface CommandPaletteItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface CommandPaletteProps extends UICommonProps {
  readonly items: readonly CommandPaletteItem[];
  readonly label?: string;
  readonly description?: string;
  readonly open?: boolean;
  readonly query?: string;
  readonly placeholder?: string;
  readonly queryLabel?: string;
  readonly selectedId?: UIKey;
  readonly controller?: ListController;
  readonly queryController?: TextInputController;
  readonly emptyLabel?: string;
  readonly closeCommandId?: string;
  readonly dismissible?: boolean;
}

/**
 * A controlled command surface. Filtering belongs to the caller: `items` is
 * already the visible result set, while `query` is the controlled input.
 */
export const CommandPalette = (props: CommandPaletteProps): UIElement => {
  const {
    children,
    items,
    label = "command palette",
    description = "search and run commands",
    open = false,
    query = "",
    placeholder = "type a command",
    queryLabel = "command search",
    selectedId,
    controller,
    queryController,
    emptyLabel = "no matching commands",
    closeCommandId = "command-palette.close",
    dismissible = true,
    id,
    ...rest
  } = props;
  const listItems: ListProps["items"] = items.map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
    disabled: item.disabled,
    selected: item.selected,
    commandId: item.commandId ?? "command-palette.execute",
  }));
  const search = Input({
    id: suffixedId(id, "query"),
    label: queryLabel,
    value: query,
    placeholder,
    controller: queryController,
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
  });
  const results = List({
    id: suffixedId(id, "results"),
    label: `${label} results`,
    items: listItems,
    selectedId,
    controller,
    emptyLabel,
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
  });
  const content = Stack({
    direction: "column",
    children: children === undefined ? [search, results] : [search, results, children],
    style: { layout: { overflow: "clip" } },
  });
  return Popover({
    ...rest,
    id,
    label,
    description,
    open,
    dismissible,
    closeCommandId,
    role: "dialog",
    layer: "modal",
    children: content,
  });
};

export interface TreeItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly children?: readonly TreeItem[];
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly commandId?: string;
  readonly toggleCommandId?: string;
}

export interface TreeProps extends UICommonProps {
  readonly items: readonly TreeItem[];
  readonly label?: string;
  readonly selectedId?: UIKey;
  readonly emptyLabel?: string;
  readonly selectCommandId?: string;
  readonly toggleCommandId?: string;
  readonly maxVisibleItems?: number;
}

/** A controlled, flattened tree projection with explicit expand/select routes. */
export const Tree = (props: TreeProps): UIElement => {
  const {
    children,
    items,
    label = "tree",
    selectedId,
    emptyLabel = "no items",
    selectCommandId = "tree.select",
    toggleCommandId = "tree.toggle",
    maxVisibleItems = MAX_TREE_ITEMS,
    ...rest
  } = props;
  const visible = flattenTree(items, selectedId, boundedCount(maxVisibleItems));
  const rows =
    visible.length === 0
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : visible.map((entry) => treeItem(entry, selectCommandId, toggleCommandId));
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? rows : [...rows, children],
      label,
      style: mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
      semantics: treeSemantics(rest.semantics, label, visible.length),
    }),
  );
};

export interface ChartPoint {
  readonly id: UIKey;
  readonly label: string;
  readonly value: number;
  readonly description?: string;
}

export interface ChartProps extends UICommonProps {
  readonly points: readonly ChartPoint[];
  readonly label?: string;
  readonly columns?: number;
  readonly width?: number;
  readonly maxValue?: number;
  readonly valueSuffix?: string;
  readonly emptyLabel?: string;
  readonly showValues?: boolean;
}

/** A text-first bar chart that switches to a linear value summary when narrow. */
export const Chart = (props: ChartProps): UIElement => {
  const {
    children,
    points,
    label = "chart",
    columns,
    width = 24,
    maxValue,
    valueSuffix = "",
    emptyLabel = "no data",
    showValues = true,
    ...rest
  } = props;
  const safeColumns = boundedColumns(columns);
  const normalized = points.map((point) => ({
    ...point,
    value: finiteValue(point.value),
  }));
  const observedMax = normalized.reduce((maximum, point) => Math.max(maximum, point.value), 0);
  const scale = Math.max(1, finiteValue(maxValue ?? observedMax));
  const compact = safeColumns < NARROW_COLUMNS;
  const barWidth = chartBarWidth(safeColumns, width);
  const rows =
    normalized.length === 0
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : normalized.map((point) =>
          chartPoint(point, {
            compact,
            barWidth,
            scale,
            valueSuffix,
            showValues,
          }),
        );
  const summary =
    normalized.length === 0
      ? emptyLabel
      : normalized
          .map((point) => `${point.label}: ${formatValue(point.value, valueSuffix)}`)
          .join(", ");
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? rows : [...rows, children],
      label,
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: chartSemantics(rest.semantics, label, summary),
    }),
  );
};

interface VisibleTreeItem {
  readonly item: TreeItem;
  readonly depth: number;
  readonly selected: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}

interface ChartPointRenderOptions {
  readonly compact: boolean;
  readonly barWidth: number;
  readonly scale: number;
  readonly valueSuffix: string;
  readonly showValues: boolean;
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
  const drawer = Popover({
    id: suffixedId(options.id, "sidebar-drawer"),
    label: options.label,
    description: `${options.label} navigation`,
    open: options.open,
    role: "menu",
    layer: "modal",
    dismissible: true,
    closeCommandId: options.closeCommandId,
    children: options.navigation,
  });
  return Stack({
    id: suffixedId(options.id, "body"),
    direction: "column",
    children: [toggle, options.content, drawer],
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
  });
}

function statusItem(item: StatusBarItem, compact: boolean): UIElement {
  const value = item.value === undefined ? undefined : String(item.value);
  const visual = compact
    ? (value ?? item.label)
    : value === undefined
      ? item.label
      : `${item.label}: ${value}`;
  const text = Text({ text: visual, tone: item.tone });
  if (item.commandId === undefined) {
    return NativeView(
      cleanProps({
        id: item.id,
        label: item.label,
        children: text,
        style: { layout: { direction: "row", overflow: "clip" } },
        semantics: {
          role: "status",
          name: item.label,
          ...(value === undefined ? {} : { value }),
          ...(item.description === undefined ? {} : { description: item.description }),
        },
      }),
    );
  }
  return Button({
    id: item.id,
    label: item.label,
    commandId: item.commandId,
    disabled: item.disabled,
    children: text,
    semantics: {
      role: "button",
      name: item.label,
      ...(value === undefined ? {} : { value }),
      ...(item.description === undefined ? {} : { description: item.description }),
    },
  });
}

function flattenTree(
  items: readonly TreeItem[],
  selectedId: UIKey | undefined,
  maximum: number,
): readonly VisibleTreeItem[] {
  const visible: VisibleTreeItem[] = [];
  const visit = (item: TreeItem, depth: number, ancestors: ReadonlySet<TreeItem>): void => {
    if (visible.length >= maximum || depth > MAX_TREE_DEPTH || ancestors.has(item)) return;
    const hasChildren = item.children !== undefined && item.children.length > 0;
    const expanded = hasChildren && item.expanded === true;
    const selected =
      item.disabled !== true &&
      (selectedId === undefined ? item.selected === true : sameKey(item.id, selectedId));
    visible.push({ item, depth, selected, hasChildren, expanded });
    if (!expanded || item.children === undefined) return;
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(item);
    for (const child of item.children) {
      visit(child, depth + 1, nextAncestors);
      if (visible.length >= maximum) return;
    }
  };
  for (const item of items) {
    visit(item, 0, new Set<TreeItem>());
    if (visible.length >= maximum) break;
  }
  return visible;
}

function treeItem(
  entry: VisibleTreeItem,
  selectCommandId: string,
  defaultToggleCommandId: string,
): UIElement {
  const { item, depth, selected, hasChildren, expanded } = entry;
  const disabled = item.disabled === true;
  const marker = hasChildren ? (expanded ? "v" : ">") : " ";
  const prefix = `${"  ".repeat(Math.min(depth, MAX_TREE_DEPTH))}${marker} `;
  const bindings = [
    createActionBinding({
      actionId: item.id,
      commandId: item.commandId ?? selectCommandId,
      title: `select ${item.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
    ...(hasChildren
      ? [
          createActionBinding({
            actionId: item.id,
            commandId: item.toggleCommandId ?? defaultToggleCommandId,
            title: `${expanded ? "collapse" : "expand"} ${item.label}`,
            disabled,
            keyboardRoutes: [{ keys: ["ArrowLeft"] }, { keys: ["ArrowRight"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          }),
        ]
      : []),
  ];
  return NativeView(
    cleanProps({
      id: item.id,
      label: item.label,
      children: [
        Text({ text: `${prefix}${item.label}` }),
        ...(item.description === undefined
          ? []
          : [Text({ text: item.description, tone: "muted" })]),
      ],
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled,
        focusable: true,
      }),
      semantics: {
        role: "treeitem",
        name: item.label,
        ...(item.description === undefined ? {} : { description: item.description }),
        value: `depth ${String(depth)}`,
        state: { disabled, selected, expanded: hasChildren ? expanded : null },
      },
      bindings,
    }),
  );
}

function chartPoint(point: ChartPoint, options: ChartPointRenderOptions): UIElement {
  const value = formatValue(point.value, options.valueSuffix);
  const line = options.compact
    ? `${point.label}${options.showValues ? `: ${value}` : ""}`
    : `${truncate(point.label, 16).padEnd(16, " ")} ${bar(point.value, options.scale, options.barWidth)}${options.showValues ? ` ${value}` : ""}`;
  return NativeView(
    cleanProps({
      id: point.id,
      label: point.label,
      children: Text({ text: line }),
      style: { layout: { direction: "row", overflow: "clip" } },
      semantics: {
        role: "listitem",
        name: point.label,
        value,
        ...(point.description === undefined ? {} : { description: point.description }),
      },
    }),
  );
}

function bar(value: number, scale: number, width: number): string {
  const ratio = Math.max(0, Math.min(1, value / scale));
  const count = Math.round(ratio * width);
  return "#".repeat(count).padEnd(width, ".");
}

function chartBarWidth(columns: number, requested: number): number {
  const safe = boundedCount(requested);
  if (columns >= NARROW_COLUMNS) return Math.min(128, safe);
  return Math.max(1, Math.min(safe, Math.floor(Math.max(1, columns - 8) / 2)));
}

function formatValue(value: number, suffix: string): string {
  return `${String(value)}${suffix}`;
}

function finiteValue(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function truncate(value: string, length: number): string {
  if (value.length <= length) return value;
  if (length <= 1) return value.slice(0, length);
  return `${value.slice(0, length - 1)}…`;
}

function statusSemantics(
  source: UISemantics | undefined,
  label: string,
  itemCount: number,
): UISemantics {
  return {
    ...source,
    role: "status",
    name: source?.name ?? label,
    value: source?.value ?? `${String(itemCount)} status items`,
    live: source?.live ?? "polite",
  };
}

function treeSemantics(
  source: UISemantics | undefined,
  label: string,
  visibleCount: number,
): UISemantics {
  return {
    ...source,
    role: "tree",
    name: source?.name ?? label,
    value: source?.value ?? `${String(visibleCount)} visible items`,
  };
}

function chartSemantics(
  source: UISemantics | undefined,
  label: string,
  summary: string,
): UISemantics {
  return {
    ...source,
    role: "chart",
    name: source?.name ?? label,
    value: source?.value ?? summary,
  };
}

function applicationSemantics(source: UISemantics | undefined, label: string): UISemantics {
  return { ...source, role: "application", name: source?.name ?? label };
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_COLUMNS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.min(MAX_COLUMNS, Math.max(1, value));
}

function boundedWidth(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_COLUMNS, Math.max(1, value)) : 1;
}

function boundedCount(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_TREE_ITEMS, Math.max(1, value)) : 1;
}

function suffixedId(id: UIKey | undefined, suffix: string): UIKey | undefined {
  return id === undefined ? undefined : `${String(id)}:${suffix}`;
}

function isElement(value: UIElement | undefined): value is UIElement {
  return value !== undefined;
}

function intersperse(items: readonly UIElement[], separator: UIElement): readonly UIElement[] {
  const result: UIElement[] = [];
  items.forEach((item, index) => {
    if (index > 0) result.push(separator);
    result.push(item);
  });
  return result;
}

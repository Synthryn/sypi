import {
  Button,
  AppShell,
  Alert,
  Breadcrumb,
  Chart,
  CommandPalette,
  ConfirmDialog,
  Editor,
  Focusable,
  Form,
  FormField,
  Input,
  Inspector,
  MAX_INSPECTOR_DEPTH,
  MAX_INSPECTOR_DESCRIPTION_LENGTH,
  MAX_INSPECTOR_ITEMS,
  MAX_INSPECTOR_LABEL_LENGTH,
  MAX_INSPECTOR_SECTIONS,
  MAX_INSPECTOR_VALUE_LENGTH,
  List,
  Navbar,
  Panel,
  Popover,
  type PopoverProps,
  Radio,
  RadioGroup,
  RichText,
  SecretInput,
  Sidebar,
  Stack,
  StatusBar,
  Switch,
  Table,
  Tabs,
  Text,
  Toast,
  ToastStack,
  Tree,
  type StackProps,
} from "./components.ts";
import { Checkbox } from "./checkbox.ts";
import { createVirtualizedList, VirtualizedList } from "./virtualized-list.ts";
import { ScrollArea } from "./scroll-area.ts";
import { SegmentedControl } from "./segmented-control.ts";
import { Select } from "./select.ts";
import { Diff } from "./diff.ts";
import { Combobox } from "./combobox.ts";
import { ContextMenu } from "./context-menu.ts";
import { Menu } from "./menu.ts";
import { SplitPane } from "./split-pane.ts";
import { DataGrid } from "./data-grid.ts";
import type { CatalogueComponent } from "./component-types.ts";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  cx,
  MAX_CLASS_NAME_LENGTH,
  MAX_CLASS_NAME_TOKENS,
  type ClassNameValue,
  type ComposedClassName,
  type UIActionBinding,
  type UICommonProps,
  type UIChild,
  type UIElement,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type { DialogController } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import { cleanProps } from "./component-utils.ts";
import {
  boundedColumns,
  boundedSidebarWidth,
  narrowDrawerWidth,
  responsiveMode,
  shellSemantics,
  suffixedId,
} from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
export type * from "./authoring-types.ts";
export { DocumentEditor, DocumentEditorView } from "./document-editor-view.ts";
export type * from "./document-editor-view.ts";

export {
  MAX_VIRTUAL_LIST_ITEMS,
  MAX_VIRTUAL_LIST_MATERIALIZED_ROWS,
  MAX_VIRTUAL_LIST_OVERSCAN,
  MAX_VIRTUAL_LIST_ROW_HEIGHT,
  VirtualList,
  VirtualListInputError,
  renderVirtualList,
} from "@sytui/core";
export { createViewportElement, type ViewportElementFactory } from "@sytui/jsx";
export {
  MAX_BREADCRUMB_ITEMS,
  MAX_BREADCRUMB_LABEL_LENGTH,
  MAX_BREADCRUMB_SEPARATOR_LENGTH,
} from "./breadcrumb.ts";
export type {
  VirtualListDataSource,
  VirtualListInvalidationReason,
  VirtualListOptions,
  VirtualListResult,
  VirtualListRow,
  VirtualListSceneFactory,
  VirtualListViewport,
  VirtualListWindow,
} from "@sytui/core";

export {
  UI_THEME_CLASS_NAMES,
  UI_THEME_GLYPHS,
  UI_THEME_RECIPE_NAMES,
  UI_THEME_RECIPES,
  withUIThemeGlyphs,
} from "./theme.ts";
export { cx, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS };
export type { ClassNameValue, ComposedClassName };
export type { UIThemeGlyphName, UIThemeGlyphProps, UIThemeRecipeName } from "./theme.ts";

export { createActionBinding, createActionRegistry, UIActionRegistry } from "./actions.ts";
export { AgentStream } from "./agent-stream.ts";
export type { AgentStreamProps } from "./agent-stream.ts";
export { ApprovalQueue } from "./approval-queue.ts";
export type { ApprovalQueueProps } from "./approval-queue.ts";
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
  toastQueueIndexForAction,
} from "./controllers.ts";
export type { ControllerActionOptions } from "./controllers.ts";
export {
  ControllerSet,
  createControllerSetActionHandler,
  dispatchControllerSetAction,
} from "./controller-actions.ts";
export type {
  ControllerActionMap,
  ControllerSetActionHandler,
  ControllerSetActionMap,
} from "./controller-actions.ts";
export {
  ComboboxController,
  ContextMenuController,
  DialogController,
  ListController,
  MenuController,
  SelectionController,
  TableController,
  TabsController,
  TranscriptController,
  TextInputController,
  TreeController,
  VirtualizationController,
  MAX_TREE_DEPTH,
} from "./controllers.ts";
export type {
  Controller,
  ControllerDispatch,
  ControllerInput,
  ControllerResult,
  ControllerSnapshot,
  ComboboxControllerOptions,
  ComboboxSnapshot,
  ContextMenuControllerOptions,
  ContextMenuSnapshot,
  DialogSnapshot,
  SelectionControllerOptions,
  SelectionSnapshot,
  TextInputSnapshot,
  TranscriptSnapshot,
  TreeControllerItem,
  TreeControllerOptions,
  VirtualizationSnapshot,
} from "./controllers.ts";

export {
  AppShell,
  Alert,
  Breadcrumb,
  Button,
  Checkbox,
  Chart,
  CommandPalette,
  Combobox,
  ConfirmDialog,
  ContextMenu,
  DataGrid,
  Diff,
  Editor,
  Focusable,
  Form,
  FormField,
  createVirtualizedList,
  VirtualizedList,
  Input,
  Inspector,
  MAX_INSPECTOR_DEPTH,
  MAX_INSPECTOR_DESCRIPTION_LENGTH,
  MAX_INSPECTOR_ITEMS,
  MAX_INSPECTOR_LABEL_LENGTH,
  MAX_INSPECTOR_SECTIONS,
  MAX_INSPECTOR_VALUE_LENGTH,
  List,
  Menu,
  Navbar,
  Panel,
  Popover,
  Radio,
  RadioGroup,
  RichText,
  Sidebar,
  ScrollArea,
  SegmentedControl,
  Select,
  SecretInput,
  SplitPane,
  Stack,
  StatusBar,
  Switch,
  Table,
  Tabs,
  Text,
  Toast,
  ToastStack,
  Tree,
};
export type {
  AppShellProps,
  BreadcrumbItem,
  BreadcrumbProps,
  CatalogueTone,
  ChartPoint,
  ChartProps,
  CommandPaletteItem,
  CommandPaletteProps,
  ButtonProps,
  AlertProps,
  ConfirmDialogProps,
  ConfirmDialogAction,
  ConfirmDialogSeverity,
  EditorProps,
  FocusableProps,
  FormFieldProps,
  FormProps,
  InputProps,
  InspectorItem,
  InspectorProps,
  InspectorSection,
  InspectorSensitiveValuePolicy,
  InspectorValue,
  ListItem,
  ListProps,
  NavbarProps,
  PanelProps,
  PopoverProps,
  PopoverRole,
  SidebarProps,
  StackProps,
  StatusBarItem,
  StatusBarProps,
  TabItem,
  TableCell,
  TableColumn,
  TableProps,
  TableRow,
  TabsProps,
  TextProps,
  TreeItem,
  TreeProps,
  ToastProps,
  ToastStackProps,
  SwitchProps,
  FeedbackTone,
  SecretInputProps,
  SecretInputRevealMode,
} from "./components.ts";
export * from "./catalogue-phase2.ts";
export {
  createExtensionScope,
  MAX_EXTENSION_CHILDREN,
  MAX_EXTENSION_ELEMENTS,
  MAX_EXTENSION_DEPTH,
  MAX_EXTENSION_LABEL_LENGTH,
  MAX_EXTENSION_SLOTS,
  MAX_EXTENSION_TEXT_LENGTH,
  MAX_EXTENSION_WIDTH,
} from "./extension-slots.ts";
export type {
  CustomCellRenderer,
  ExtensionRegistrationOptions,
  ExtensionRenderContext,
  ExtensionScope,
  ExtensionScopeOptions,
  ExtensionSlot,
  ExtensionSlotKind,
  ExtensionSlotProps,
  RichRunRenderer,
} from "./extension-slots.ts";
export { MAX_TOAST_STACK_ITEMS } from "./toast-stack.ts";
export type { ToastQueueItem, ToastQueueTone } from "@sytui/controllers";
export type { CheckboxProps } from "./checkbox.ts";
export type { RadioProps } from "./controls.ts";
export type { RadioGroupItem, RadioGroupProps } from "./radio-group.ts";
export {
  MAX_RICH_TEXT_LENGTH,
  MAX_RICH_TEXT_RUNS,
  MAX_RICH_TEXT_SEMANTIC_VALUE,
} from "./rich-text.ts";
export type { RichTextProps, RichTextRun } from "./rich-text.ts";
export {
  commandPaletteItemsFromInspection,
  filterCommandPaletteItems,
  MAX_COMMAND_PALETTE_CONFLICTS,
  MAX_COMMAND_PALETTE_ROUTES,
} from "./catalogue/palette.ts";
export type { CommandPaletteInspection } from "./catalogue/palette.ts";
export type { SegmentedControlItem, SegmentedControlProps } from "./segmented-control.ts";
export type { SelectItem, SelectOption, SelectProps } from "./select.ts";
export type {
  CatalogueComponent,
  ComboboxProps,
  ContextMenuProps,
  MenuItem,
  MenuProps,
} from "./component-types.ts";
export {
  DEFAULT_DATA_GRID_MATERIALIZED_ROWS,
  MAX_DATA_GRID_COLUMNS,
  MAX_DATA_GRID_MATERIALIZED_ROWS,
} from "./data-grid.ts";
export type { DataGridCell, DataGridColumn, DataGridProps, DataGridRow } from "./data-grid.ts";
export {
  DEFAULT_DIFF_MAX_LINES,
  MAX_DIFF_LABEL_LENGTH,
  MAX_DIFF_LINE_LENGTH,
  MAX_DIFF_LINES,
  MAX_DIFF_MATERIALIZED,
  MAX_DIFF_INTRA_LINE_GRAPHEMES,
  MAX_DIFF_INTRA_LINE_WORK,
  MAX_DIFF_SPANS_PER_LINE,
  MAX_DIFF_SEMANTIC_PREVIEW_LENGTH,
  MAX_DIFF_SOURCE_LENGTH,
} from "./diff.ts";
export type {
  DiffLine,
  DiffLineInput,
  DiffLineKind,
  DiffProps,
  DiffSource,
  DiffSpan,
  DiffSpanKind,
} from "./diff.ts";
export type {
  VirtualizedListModel,
  VirtualizedListOptions,
  VirtualizedListRenderContext,
  VirtualizedListRenderItem,
} from "./virtualized-list.ts";
export { createScrollBarModel, MAX_SCROLLBAR_TRACK } from "./scroll-area.ts";
export type {
  ScrollAreaProps,
  ScrollBarGeometry,
  ScrollBarModel,
  ScrollBarOptions,
} from "./scroll-area.ts";
export {
  DEFAULT_SPLIT_PANE_BREAKPOINT,
  DEFAULT_SPLIT_PANE_COLUMNS,
  MAX_SPLIT_PANE_DIMENSION,
} from "./split-pane.ts";
export type { SplitPaneOrientation, SplitPaneProps } from "./split-pane.ts";
export { EmptyState, FailureState, LoadingState, StatusState } from "./states.ts";
export type {
  EmptyStateProps,
  FailureStateProps,
  LoadingStateProps,
  StatusStateKind,
  StatusStateProps,
} from "./states.ts";
export { KeyboardLegend } from "./legend.ts";
export type {
  KeyboardLegendInspection,
  KeyboardLegendItem,
  KeyboardLegendProps,
} from "./legend.ts";
export {
  CodeBlock,
  CODE_TRUNCATION_MARKER,
  defaultCodeHighlighter,
  MAX_CODE_BLOCK_LINES,
  MAX_CODE_BLOCK_SOURCE_LENGTH,
  MAX_CODE_BLOCK_TOKENS,
  MAX_CODE_TOKEN_LENGTH,
} from "./code-block.ts";
export { Markdown } from "./markdown.ts";
export {
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_INLINE_NODES,
  MAX_MARKDOWN_LABEL_LENGTH,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MARKDOWN_TRUNCATION_MARKER,
} from "./markdown.ts";
export { MarkdownController } from "./markdown.ts";
export type { CodeBlockProps } from "./code-block.ts";
export type {
  CodeHighlighter,
  CodeHighlighterContext,
  CodeToken,
  CodeTokenKind,
} from "./code-block.ts";
export type {
  MarkdownBlock,
  MarkdownControllerMetrics,
  MarkdownControllerSnapshot,
  MarkdownProps,
} from "./markdown.ts";
export { Composer } from "./composer.ts";
export type {
  ComposerProps,
  ComposerStatus,
  ComposerTool,
  ComposerToolState,
  ComposerToolStatus,
} from "./composer.ts";
export { Transcript, TRANSCRIPT_TRUNCATION_MARKER } from "./transcript.ts";
export type {
  TranscriptEntry,
  TranscriptEntryKind,
  TranscriptKey,
  TranscriptProps,
  TranscriptRole,
  TranscriptStatus,
} from "./transcript.ts";
export {
  DEFAULT_LOG_VIEWER_MATERIALIZED,
  LOG_VIEWER_CONTENT_TRUNCATION_MARKER,
  LOG_VIEWER_TRUNCATION_MARKER,
  LogViewer,
  MAX_LOG_VIEWER_ENTRIES,
  MAX_LOG_VIEWER_LABEL_LENGTH,
  MAX_LOG_VIEWER_LINE_LENGTH,
  MAX_LOG_VIEWER_MATERIALIZED,
  MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH,
} from "./log-viewer.ts";
export type {
  LogViewerEntry,
  LogViewerLevel,
  LogViewerProps,
  LogViewerStatus,
} from "./log-viewer.ts";
export {
  DEFAULT_PROGRESS_WIDTH,
  MAX_PROGRESS_DESCRIPTION_LENGTH,
  MAX_PROGRESS_LABEL_LENGTH,
  MAX_PROGRESS_WIDTH,
  Progress,
} from "./progress.ts";
export type { ProgressProps } from "./progress.ts";
export * from "./prompt-tools.ts";
export * from "./theme-picker.ts";
export * from "./which-key.ts";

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
  /** Terminal width used to make a narrow dialog a full-width sheet. */
  readonly columns?: number;
  /** Optional headless dialog lifecycle state. */
  readonly controller?: DialogController;
}

/**
 * Creates a plain view without imposing a role or interaction behavior.
 * Use `Box` when a component needs a stable layout boundary but no visual
 * policy of its own.
 */
export const Box: CatalogueComponent<BoxProps> = (props: BoxProps): UIElement => {
  const { children, label, ...rest } = props;
  return NativeView(cleanProps({ ...rest, children, label }));
};

/** Creates a column stack without requiring a direction prop at each callsite. */
export const Column: CatalogueComponent<ColumnProps> = (props: ColumnProps): UIElement =>
  Stack({ ...props, direction: "column" });

/** Creates a row stack without requiring a direction prop at each callsite. */
export const Row: CatalogueComponent<RowProps> = (props: RowProps): UIElement =>
  Stack({ ...props, direction: "row" });

/**
 * Creates a modal-capable overlay with a stable dialog role. Dismissal is
 * opt-in so applications can choose whether Escape and secondary-click are
 * commands for their own dialog lifecycle.
 */
export const Dialog: CatalogueComponent<DialogProps> = (props: DialogProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Dialog(resolvedProps));
  }
  const {
    children,
    label = "dialog",
    description,
    layer = "modal",
    dismissible = false,
    open = true,
    columns,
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
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  return NativeOverlay(
    cleanProps({
      ...rest,
      children,
      layer,
      style: mergeDialogStyle(rest.style, narrow),
      semantics: dialogSemantics(rest.semantics, label, description),
      bindings: bindings ?? (dismissible ? dialogBindings() : undefined),
    }),
  );
};

/** A drawer-specialized popover with menu semantics and safe dismissal defaults. */
export interface DrawerProps extends PopoverProps {
  /** Optional drawer panel width in terminal cells. */
  readonly panelWidth?: number;
  /** Accessible name for the surface outside the drawer panel. */
  readonly backdropLabel?: string;
  /** Command emitted by a primary click on the outside surface. */
  readonly backdropCommandId?: string;
}

export const Drawer: CatalogueComponent<DrawerProps> = (props: DrawerProps): UIElement => {
  const {
    panelWidth: sourcePanelWidth,
    backdropLabel: sourceBackdropLabel,
    backdropCommandId: sourceBackdropCommandId,
    ...popoverProps
  } = props;
  const label = props.label ?? "drawer";
  const closeCommandId = props.closeCommandId ?? "popover.close";
  const backdropLabel = sourceBackdropLabel ?? `close ${label}`;
  const backdropCommandId = sourceBackdropCommandId ?? closeCommandId;
  const bindings =
    props.bindings ??
    (props.dismissible === false ? undefined : defaultDrawerBindings(closeCommandId, label));
  const panel = NativeView(
    cleanProps({
      children: props.children,
      style: {
        layout: {
          direction: "column",
          overflow: props.style?.layout?.overflow ?? "clip",
          ...(sourcePanelWidth === undefined ? {} : { width: drawerCells(sourcePanelWidth) }),
        },
      },
    }),
  );
  const backdrop = NativeView(
    cleanProps({
      label: backdropLabel,
      style: {
        layout: {
          direction: "column",
          width: { kind: "fraction", weight: 1 },
          height: { kind: "percent", basisPoints: 10_000 },
        },
        interaction: { pointerEvents: "auto", focusable: false, disabled: false },
      },
      semantics: { role: "region", name: backdropLabel },
      bindings:
        props.dismissible === false
          ? undefined
          : [
              createActionBinding({
                commandId: backdropCommandId,
                title: `close ${label}`,
                pointerRoutes: Object.freeze([
                  { gesture: "activate", button: "primary" },
                  { gesture: "context", button: "secondary" },
                ]),
              }),
            ],
    }),
  );
  return Popover({
    ...popoverProps,
    role: props.role === "dialog" ? "menu" : (props.role ?? "menu"),
    layer: "modal",
    dismissible: props.dismissible ?? true,
    open: props.open ?? false,
    label,
    style: drawerStyle(props.style),
    children: [panel, backdrop],
    ...(bindings === undefined ? {} : { bindings }),
  });
};

export type { ResponsiveColumns, ResponsiveMode } from "./catalogue/shell-policy.ts";
export type ResponsiveNarrowMode = "drawer" | "stack";

export interface ResponsiveShellProps extends UICommonProps {
  /** Current terminal width in cells, supplied by the host render context. */
  readonly columns: number;
  readonly label?: string;
  /** The navigation surface shown beside content or inside the narrow drawer. */
  readonly sidebar?: UIChild;
  readonly sidebarLabel?: string;
  readonly sidebarWidth?: number;
  /** Controlled expansion state; focus managers can re-render this value. */
  readonly sidebarExpanded?: boolean;
  /** Compact rail width used while `sidebarExpanded` is false. */
  readonly sidebarCollapsedWidth?: number;
  readonly contentLabel?: string;
  /** Narrow mode keeps navigation visible or turns it into a controlled drawer. */
  readonly narrowMode?: ResponsiveNarrowMode;
  readonly drawerOpen?: boolean;
  readonly drawerLabel?: string;
  readonly drawerCommandId?: string;
  readonly drawerCloseCommandId?: string;
  readonly drawerBindings?: readonly UIActionBinding[];
  readonly drawerController?: DialogController;
}

export { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
export { withResponsiveColumns } from "./responsive.ts";

/**
 * Composes a browser-familiar application shell without coupling it to an app
 * state shape. At narrow widths the caller controls whether the sidebar stays
 * stacked or is exposed through a keyboard/mouse-accessible drawer.
 */
export const ResponsiveShell: CatalogueComponent<ResponsiveShellProps> = (
  props: ResponsiveShellProps,
): UIElement => {
  const {
    children,
    columns,
    sidebar,
    sidebarLabel = "sidebar",
    sidebarWidth = 24,
    sidebarExpanded,
    sidebarCollapsedWidth,
    contentLabel,
    label = "application",
    narrowMode = "drawer",
    drawerOpen = false,
    drawerLabel = `open ${sidebarLabel}`,
    drawerCommandId = "shell.drawer.toggle",
    drawerCloseCommandId = "shell.drawer.close",
    drawerBindings,
    drawerController,
    id,
    semantics: sourceSemantics,
    ...rest
  } = props;
  const mode = responsiveMode(columns);
  const safeColumns = boundedColumns(columns);
  const safeSidebarWidth = Math.min(safeColumns, boundedSidebarWidth(sidebarWidth));
  const drawerWidth = narrowDrawerWidth(safeColumns, safeSidebarWidth);
  const content = Panel({
    id: suffixedId(id, "content"),
    label: contentLabel ?? `${label} content`,
    children,
    style: { layout: { width: { kind: "fraction", weight: 1 } } },
  });
  const navigation = Sidebar({
    id: suffixedId(id, "sidebar"),
    label: sidebarLabel,
    width: safeSidebarWidth,
    ...(sidebarExpanded === undefined ? {} : { expanded: sidebarExpanded }),
    ...(sidebarCollapsedWidth === undefined ? {} : { collapsedWidth: sidebarCollapsedWidth }),
    children: sidebar,
  });
  const semantics = shellSemantics(sourceSemantics, label);

  if (mode === "wide" || narrowMode === "stack") {
    return Stack({
      ...rest,
      style: shellStyle(rest.style, mode === "wide" ? "row" : "column"),
      children: [navigation, content],
      direction: mode === "wide" ? "row" : "column",
      id,
      label,
      semantics,
    });
  }

  const drawerIsOpen = drawerController?.snapshot.open ?? drawerOpen;
  const drawer = Drawer({
    id: suffixedId(id, "drawer"),
    label: sidebarLabel,
    description: `${sidebarLabel} navigation`,
    open: drawerIsOpen,
    closeCommandId: drawerCloseCommandId,
    panelWidth: drawerWidth,
    controller: drawerController,
    children: Sidebar({
      label: sidebarLabel,
      width: drawerWidth,
      children: sidebar,
    }),
    ...(drawerBindings === undefined ? {} : { bindings: drawerBindings }),
  });
  const toggle = Button({
    id: suffixedId(id, "drawer-toggle"),
    label: drawerLabel,
    commandId: drawerCommandId,
    semantics: { role: "button", state: { expanded: drawerIsOpen } },
    children: Text({ text: drawerLabel }),
  });
  return Stack({
    ...rest,
    style: shellStyle(rest.style, "column"),
    children: [toggle, content, drawer],
    direction: "column",
    id,
    label,
    semantics,
  });
};

function mergeDialogStyle(style: UIStyle | undefined, narrow: boolean): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: "column",
      ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
    },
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

function defaultDrawerBindings(commandId: string, label: string): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: `close ${label}`,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ]);
}

function drawerStyle(style: UIStyle | undefined): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: "row",
      width: { kind: "percent", basisPoints: 10_000 },
      height: { kind: "percent", basisPoints: 10_000 },
    },
  };
}

function shellStyle(style: UIStyle | undefined, direction: "column" | "row"): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction,
      width: style?.layout?.width ?? { kind: "percent", basisPoints: 10_000 },
    },
  };
}

function drawerCells(value: number): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return Object.freeze({
    kind: "cells",
    value: Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0,
  });
}

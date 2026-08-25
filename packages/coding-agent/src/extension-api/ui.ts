/**
 * UI surface: the ExtensionUIContext handed to extensions for interaction, the
 * renderer contracts, and the package-owned board, overlay, form, segment, span,
 * and layout helpers that build interactive surfaces on top of the host.
 */

/** UI context for extensions to request interactive UI. */
export type { ExtensionUIContext } from "../core/extensions/types.ts";
/** A host-owned board request; runtime and overlay host stay private. */
export type { ExtensionBoardOptions } from "../core/extensions/types.ts";
/** Options for extension UI dialogs. */
export type { ExtensionUIDialogOptions } from "../core/extensions/types.ts";
/** Placement for extension widgets. */
export type { WidgetPlacement, ExtensionWidgetOptions } from "../core/extensions/types.ts";
/** Raw terminal input listener for extensions. */
export type { TerminalInputHandler } from "../core/extensions/types.ts";
/** Working indicator configuration for the streaming loader. */
export type { WorkingIndicatorOptions } from "../core/extensions/types.ts";
/** Autocomplete and editor customization factories. */
export type { AutocompleteProviderFactory, EditorFactory } from "../core/extensions/types.ts";
/** Custom message and entry renderer contracts. */
export type {
  MessageRenderer,
  MessageRenderOptions,
  EntryRenderer,
  EntryRenderOptions,
} from "../core/extensions/types.ts";

// ── safe terminal primitives ──

/** Stateless terminal components for extension-owned surfaces. */
export {
  Box,
  CancellableLoader,
  Loader,
  Markdown,
  Spacer,
  Text,
  TruncatedText,
} from "@synthryn/sypi-tui";
export type {
  Component,
  DefaultTextStyle,
  LoaderIndicatorOptions,
  LoaderMessageRenderer,
  LoaderMotion,
  LoaderScheduler,
  MarkdownOptions,
  MarkdownTheme,
  TUI,
} from "@synthryn/sypi-tui";
/** Responsive line-building helpers for stateless extension surfaces. */
export { box, fitLine, vstack } from "../core/tui/layout.ts";
export type { Align, BoxOptions, LineBuilder, Padding } from "../core/tui/layout.ts";

// ── board selection and forms ──

/** Height of a package-routed board: "anchored" | "full" | "centered". */
export type { BoardHeight } from "../core/tui/selection.ts";
/** Board host with render, theme, and foreground accessors. */
export type { BoardHost, BoardOptions, BoardBuild } from "../core/tui/selection.ts";
/** Host-routing fallbacks that opt a board into the `runBoard` lifecycle. */
export type { BoardRouteOptions } from "../core/tui/selection.ts";
/** Mount a package-owned interactive board through the host overlay lifecycle. */
export { mountBoard } from "../core/tui/selection.ts";
/** Select one item with the same semantics for mouse and keyboard. */
export { pickValue } from "../core/tui/selection.ts";
/** Run a linear form, aborting without committing values when any step closes. */
export { runForm } from "../core/tui/selection.ts";
/** Form step shapes: input, pick, and confirm. */
export type {
  InputStep,
  PickStep,
  ConfirmStep,
  FormStep,
  FormResult,
} from "../core/tui/selection.ts";

// ── overlays ──

/** Mount a width-safe component with render caching and explicit invalidation. */
export { tuiComponent } from "../core/tui/component.ts";
/** Number of package-routed boards whose focused lifecycle is still open. */
export { openBoardCount } from "../core/tui/overlay.ts";
/** Visible list rows after centered-board chrome, capped for stable navigation. */
export { rowBudget } from "../core/tui/overlay.ts";
/** Rows a centered modal body may render before the overlay clips the card's bottom chrome. */
export { modalBodyRows } from "../core/tui/overlay.ts";
/** Route a board through framed TUI, dialog, or headless presentation. */
export { runBoard } from "../core/tui/overlay.ts";
/** Result of a routed board: which presentation ran and its value. */
export type { BoardRun } from "../core/tui/overlay.ts";
/** Options for framed overlay chrome. */
export type { FramedOverlayOptions } from "../core/tui/overlay.ts";
/** Overlay factory: builds a component for the host to mount. */
export type {
  OverlayFactory,
  OverlayHost,
  OverlayHostOptions,
  OverlayComponent,
} from "../core/tui/overlay.ts";
/** Overlay controller with a host-independent cancellation path. */
export type { OverlayController, OverlayViewport } from "../core/tui/overlay.ts";
/** Modal footprints and the run-board routing options. */
export type { ModalSize, BoardRoute, BoardRuntime, RunBoardOptions } from "../core/tui/overlay.ts";
/** Mount a focused overlay, or framed chrome centered, with cancellation. */
export { mountOverlay, mountFramedOverlay } from "../core/tui/overlay.ts";
/** Resolve centered overlay geometry from a semantic modal size. */
export {
  modalOverlayOptions,
  modalOverlayWidth,
  modalOverlayMaxHeight,
} from "../core/tui/overlay.ts";
/** Compose a focused component with shared modal chrome and geometry. */
export { modalComponent, resolveModalGeometry } from "../core/tui/modal.ts";
/** Modal component contracts for custom framed surfaces. */
export type {
  ModalComponent,
  ModalComponentOptions,
  ModalGeometry,
  ModalTheme,
  ModalViewport,
} from "../core/tui/modal.ts";

// ── reusable component surfaces ──

/** Build a rounded semantic panel with width-safe content and legend chrome. */
export { panel, panelComponent } from "../core/tui/panel.ts";
/** Panel content, legend, and managed-component contracts. */
export type {
  PanelComponentOptions,
  PanelContent,
  PanelLegend,
  PanelOptions,
} from "../core/tui/panel.ts";
/** Compose rendering while retaining the child's input and lifecycle contract. */
export { composeComponent } from "../core/tui/interaction.ts";
/** Component composition and ownership contracts. */
export type {
  ComponentComposition,
  ComponentOwnership,
  ComponentRenderer,
} from "../core/tui/interaction.ts";
/** Typed picker built on the shared SelectList navigation component. */
export { Picker } from "../core/tui/picker.ts";
/** Picker item, selection, theme, and configuration contracts. */
export type {
  PickerItem,
  PickerOptions,
  PickerSelection,
  PickerTheme,
} from "../core/tui/picker.ts";
/** Typed multi-selection with bulk actions and detail drill-in. */
export { MultiSelect } from "../core/tui/multi-select.ts";
/** Multi-select item, state, submission, legend, and theme contracts. */
export type {
  MultiSelectAction,
  MultiSelectActionRow,
  MultiSelectDetail,
  MultiSelectItem,
  MultiSelectLegend,
  MultiSelectOptions,
  MultiSelectSelection,
  MultiSelectState,
  MultiSelectSubmission,
  MultiSelectTheme,
} from "../core/tui/multi-select.ts";
/** Picker with live query filtering and match highlighting. */
export { SearchablePicker } from "../core/tui/searchable-picker.ts";
/** Searchable picker configuration and theme contracts. */
export type {
  SearchablePickerOptions,
  SearchablePickerTheme,
} from "../core/tui/searchable-picker.ts";
/** Focused single-line text prompt with validation and keyboard/mouse parity. */
export { TextInput, TextPrompt } from "../core/tui/text-prompt.ts";
/** Text prompt focus, status, and configuration contracts. */
export type {
  TextInputOptions,
  TextPromptFocus,
  TextPromptOptions,
  TextPromptStatus,
  TextPromptStatusValue,
} from "../core/tui/text-prompt.ts";
/** Responsive single-selection list with an inspector detail pane. */
export { ListDetail } from "../core/tui/list-detail.ts";
/** List-detail selection, rendering, pane, and configuration contracts. */
export {
  LIST_DETAIL_BREAKPOINT,
  type ListDetailItem,
  type ListDetailOptions,
  type ListDetailPane,
  type ListDetailRenderContext,
  type ListDetailRenderer,
  type ListDetailSelection,
} from "../core/tui/list-detail.ts";
/** Responsive board chrome with shared state, viewport, and legend slots. */
export { BoardShell, boardShell, resolveBoardShellRowBudget } from "../core/tui/board-shell.ts";
/** Board-shell placement, state, content, and row-budget contracts. */
export type {
  BoardShellChromeRows,
  BoardShellComponent,
  BoardShellContent,
  BoardShellOptions,
  BoardShellPlacement,
  BoardShellRowBudget,
  BoardShellState,
  BoardShellStateSource,
} from "../core/tui/board-shell.ts";
/** Async picker with cancellable loading, retry, and stale-result protection. */
export { AsyncSearchablePicker } from "../core/tui/async-searchable-picker.ts";
/** Async picker loading context, state, and configuration contracts. */
export type {
  AsyncSearchablePickerLoadContext,
  AsyncSearchablePickerOptions,
  AsyncSearchablePickerState,
} from "../core/tui/async-searchable-picker.ts";
/** Responsive action surface with caller-owned state and derived legends. */
export { ActionBar, ActionList } from "../core/tui/action-bar.ts";
/** Action-bar labels, predicates, invocation, theme, and configuration contracts. */
export type {
  ActionBarAction,
  ActionBarInputSignal,
  ActionBarLabel,
  ActionBarLayout,
  ActionBarLegend,
  ActionBarOptions,
  ActionBarPredicate,
  ActionBarTheme,
  ActionBarInvocation,
  ActionListOptions,
  ResolvedActionBarAction,
} from "../core/tui/action-bar.ts";
/** Focusable settings surface with grouped search and submenu routing. */
export { SettingsPanel } from "../core/tui/settings-panel.ts";
/** Settings-panel values, themes, and configuration contracts. */
export type { SettingsPanelOptions, SettingsPanelTheme } from "../core/tui/settings-panel.ts";
export type { SettingItem, SettingsListTheme } from "@synthryn/sypi-tui";
/** Ordered focus trap that routes keyboard and pointer focus to one child. */
export { FocusScope } from "../core/tui/focus-scope.ts";
/** Focus scope rendering and lifecycle contracts. */
export type {
  FocusScopeOptions,
  FocusScopeRenderHook,
  FocusScopeRenderState,
} from "../core/tui/focus-scope.ts";
/** Binding-derived responsive footer legend helpers. */
export { legend, legendComponent, legendLine } from "../core/tui/legend.ts";
/** Legend builder and cached-component contracts. */
export type { LegendComponentOptions, LegendOptions, LegendStyle } from "../core/tui/legend.ts";
/** Fixed-row keyboard and wheel scroll viewport. */
export { ScrollFrame } from "../core/tui/scroll-frame.ts";
/** Scroll-frame geometry and state contracts. */
export type {
  ScrollFrameMessage,
  ScrollFrameOptions,
  ScrollFrameState,
} from "../core/tui/scroll-frame.ts";
/** Typed modal confirmation with severity-aware defaults. */
export { ConfirmDialog } from "../core/tui/confirm-dialog.ts";
/** Confirmation result and configuration contracts. */
export type {
  ConfirmDialogAction,
  ConfirmDialogOptions,
  ConfirmDialogResult,
  ConfirmDialogSeverity,
} from "../core/tui/confirm-dialog.ts";
/** Typed, staged form over shared text and selection controls. */
export { Form } from "../core/tui/form.ts";
/** Form field, value, theme, and submission contracts. */
export type {
  BooleanFormField,
  ChoiceFormField,
  ConfirmFormField,
  FormChoice,
  FormFieldDefinition,
  FormOptions,
  FormSubmitContext,
  FormTheme,
  TextFormField,
  FormValues,
} from "../core/tui/form.ts";
/** Deduplicating severity-aware notices with deterministic expiry injection. */
export { NoticeStack } from "../core/tui/notice-stack.ts";
/** Notice data, scheduling, host, and theme contracts. */
export type {
  Notice,
  NoticeAction,
  NoticeClock,
  NoticeLevel,
  NoticeLifetime,
  NoticeScheduler,
  NoticeSnapshot,
  NoticeStackHost,
  NoticeStackOptions,
  NoticeStackTheme,
  NoticeTimer,
  NoticeUpdate,
} from "../core/tui/notice-stack.ts";
/** Responsive split or focused stack for pane-based surfaces. */
export { splitPane } from "../core/tui/split-pane.ts";
/** Split-pane sizing, focus, and lifecycle contracts. */
export type {
  SplitPaneChild,
  SplitPaneChildren,
  SplitPaneComponent,
  SplitPaneConstraint,
  SplitPaneLayoutMode,
  SplitPaneNarrowMode,
  SplitPaneOptions,
  SplitPaneOwnership,
} from "../core/tui/split-pane.ts";
/** Selectable width-safe data table. */
export { Table } from "../core/tui/table.ts";
/** Table columns, selection, theme, and configuration contracts. */
export type {
  TableColumn,
  TableColumnAlign,
  TableColumnSize,
  TableOptions,
  TableSelection,
  TableTheme,
} from "../core/tui/table.ts";
/** Expandable hierarchical tree surface. */
export { Tree } from "../core/tui/tree.ts";
/** Tree node, selection, theme, and configuration contracts. */
export type { TreeNode, TreeOptions, TreeSelection, TreeTheme } from "../core/tui/tree.ts";
/** Deterministic idle/loading/success/error state surface. */
export { AsyncStateView } from "../core/tui/async-state.ts";
/** Async state, theme, and configuration contracts. */
export type { AsyncState, AsyncStateOptions, AsyncStateTheme } from "../core/tui/async-state.ts";
/** Responsive dimensions and body-budget helpers for custom surfaces. */
export {
  boundedBodyRows,
  COMPACT_BODY_ROW_BOUNDS,
  contentRows,
  contentWidth,
  MIN_SAFE_COLUMNS,
  NARROW_BREAKPOINT_COLUMNS,
  normalizeTerminalDimensions,
  responsiveViewportMode,
} from "../core/tui/viewport.ts";
/** Responsive viewport contracts. */
export type {
  BodyRowBounds,
  ResponsiveViewportMode,
  TerminalDimensionDefaults,
  TerminalDimensions,
  TerminalDimensionsInput,
  ViewportExtent,
} from "../core/tui/viewport.ts";

// ── segments, spans, and layout ──

/** Build a segmented status bar with provider callbacks. */
export { createSegmentBar } from "../core/tui/segment.ts";
/** Segment bar types. */
export type {
  SegmentBar,
  SegmentBarOptions,
  SegmentProvider,
  SegmentSpec,
} from "../core/tui/segment.ts";
/** Bind a theme to foreground/background functions. */
export { bindTheme } from "../core/tui/span.ts";
/** Theme-bound foreground/background accessors. */
export type { BoundTheme } from "../core/tui/span.ts";
/** Build one styled span with a theme color role. */
export { span } from "../core/tui/span.ts";
/** Styled-span text and legacy shape types. */
export type { StyledText, StyledSpan } from "../core/tui/span.ts";
/** Horizontal stack layout helper. */
export { hstack } from "../core/tui/layout.ts";
/** Pad a string to a visible-column width. */
export { padTo } from "../core/tui/layout.ts";
/** Column and options types for hstack. */
export type { Column, HstackOptions } from "../core/tui/layout.ts";
/** Generic tool-card renderer and its argument helper. */
export { genericToolCard, strArg, toolCardRenderers } from "../core/tui/tool-card.ts";
/** Working-activity message helpers and the shared activity service. */
export { activityMessage, toolActivity } from "../core/tui/activity.ts";
/** Activity phrase shape. */
export type { ActivityPhrase } from "../core/tui/activity.ts";
/** Horizontal frame rule and rule() line builder. */
export { FRAME_HORIZONTAL, rule } from "../core/tui/frame.ts";
/** Compact visual meter for a ratio. */
export { fillMeter } from "../core/tui/meter.ts";
/** Meter options. */
export type { FillMeterOptions } from "../core/tui/meter.ts";
/** Line clamping and visible-width measurement. */
export { clampLines, visibleWidth } from "../core/tui/width.ts";

// ── key-value panes, progress lists, and cards ──

/** Paint one `label value` pane with aligned labels. */
export { keyValue } from "../core/tui/key-value.ts";
/** Key-value pane row and options types. */
export type { KeyValueOptions, KeyValueRow } from "../core/tui/key-value.ts";
/** Render a progress list of rows with status + elapsed columns. */
export { progressList } from "../core/tui/progress.ts";
/** Progress list row and options types. */
export type { ProgressOptions, ProgressRowInput } from "../core/tui/progress.ts";
/** Advance the shared spinner frame sequence. */
export { spinnerFrame } from "../core/tui/progress.ts";
/** Shared spinner frame glyphs. */
export { SPINNER_FRAMES } from "../core/tui/progress.ts";
/** Paint a bordered card with title, body, and hint. */
export { card } from "../core/tui/card.ts";
/** Build a rounded card from pre-rendered text at an exact terminal width. */
export { frameCard } from "../core/tui/card.ts";
/** Card options. */
export type { CardOptions } from "../core/tui/card.ts";
/** Frame glyph sets per variant. */
export { FRAME_GLYPHS } from "../core/tui/frame.ts";
/** Frame glyph and variant types. */
export type { FrameGlyphSet, FrameVariant } from "../core/tui/frame.ts";

// ── tabs and review panes ──

/** One tab: label, validity, and body builder. */
export type { TabPane } from "../core/tui/tabs.ts";
/** One review row: label, value, and validity. */
export type { ReviewRow } from "../core/tui/tabs.ts";
/** Tabs constructor options. */
export type { TabsOptions } from "../core/tui/tabs.ts";
/** Result of one Tabs keypress: cancel, moved, or ignored. */
export type { TabsSignal } from "../core/tui/tabs.ts";
/** Render the review pane from label/value/validity rows. */
export { reviewPane } from "../core/tui/tabs.ts";
/** Interactive tab strip with a review pane and legend. */
export { Tabs } from "../core/tui/tabs.ts";

// ── host editor class ──

/** The host's interactive prompt editor class; subclass via `setEditorComponent`. */
export { CustomEditor } from "../modes/interactive/components/custom-editor.ts";

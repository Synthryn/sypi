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

// ── board selection and forms ──

/** Height of a package-routed board: "anchored" | "full" | "centered". */
export type { BoardHeight } from "../core/tui/selection.ts";
/** Board host with render, theme, and foreground accessors. */
export type { BoardHost, BoardOptions, BoardBuild } from "../core/tui/selection.ts";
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

/** Number of package-routed boards whose focused lifecycle is still open. */
export { openBoardCount } from "../core/tui/overlay.ts";
/** Visible list rows after centered-board chrome, capped for stable navigation. */
export { rowBudget } from "../core/tui/overlay.ts";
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
/** Horizontal stack layout helper. */
export { hstack } from "../core/tui/layout.ts";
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

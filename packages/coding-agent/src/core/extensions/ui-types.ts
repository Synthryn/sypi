/**
 * The UI surface an extension may drive: dialogs, widgets, the footer and
 * header rows, the editor, and theme access.
 *
 * Each mode (interactive, RPC, print) supplies its own implementation, so every
 * member here has to be expressible without a terminal.
 */

import type {
  AutocompleteProvider,
  Component,
  EditorComponent,
  EditorTheme,
  OverlayHandle,
  OverlayOptions,
  TUI,
} from "@synthryn/sypi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { ReadonlyFooterDataProvider } from "../footer-data-provider.ts";
import type { KeybindingsManager } from "../keybindings.ts";
import type { BoardRun, RunBoardOptions } from "../tui/overlay.ts";
import type { UsageSnapshotReader } from "../usage-snapshot.ts";

/** Options for extension UI dialogs. */
export interface ExtensionUIDialogOptions {
  /** AbortSignal to programmatically dismiss the dialog. */
  signal?: AbortSignal;
  /** Timeout in milliseconds. Dialog auto-dismisses with live countdown display. */
  timeout?: number;
}

/** Placement for extension widgets. */
export type WidgetPlacement = "aboveEditor" | "belowEditor";

/** Options for extension widgets. */
export interface ExtensionWidgetOptions {
  /** Where the widget is rendered. Defaults to "aboveEditor". */
  placement?: WidgetPlacement;
}

/** Raw terminal input listener for extensions. */
export type TerminalInputHandler = (
  data: string,
) => { consume?: boolean; data?: string } | undefined;

/** Working indicator configuration for the interactive streaming loader. */
export interface WorkingIndicatorOptions {
  /** Animation frames. Use an empty array to hide the indicator entirely. Custom frames are rendered verbatim. */
  frames?: string[];
  /** Frame interval in milliseconds for animated indicators. */
  intervalMs?: number;
}

/** Wrap the current autocomplete provider with additional behavior. */
export type AutocompleteProviderFactory = (current: AutocompleteProvider) => AutocompleteProvider;
export type EditorFactory = (
  tui: TUI,
  theme: EditorTheme,
  keybindings: KeybindingsManager,
) => EditorComponent;

/** A host-owned board request. Runtime and overlay host stay private to the package. */
export type ExtensionBoardOptions<T> = Omit<RunBoardOptions<T>, "runtime" | "host">;

/**
 * UI context for extensions to request interactive UI.
 * Each mode (interactive, RPC, print) provides its own implementation.
 */
export interface ExtensionUIContext {
  /** Show a selector and return the user's choice. */
  select(
    title: string,
    options: string[],
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined>;

  /** Show a confirmation dialog. */
  confirm(title: string, message: string, opts?: ExtensionUIDialogOptions): Promise<boolean>;

  /** Show a text input dialog. */
  input(
    title: string,
    placeholder?: string,
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined>;

  /** Show a notification to the user. */
  notify(message: string, type?: "info" | "warning" | "error"): void;

  /** Listen to raw terminal input (interactive mode only). Returns an unsubscribe function. */
  onTerminalInput(handler: TerminalInputHandler): () => void;

  /** Set status text in the footer/status bar. Pass undefined to clear. */
  setStatus(key: string, text: string | undefined): void;

  /** Set the working/loading message shown during streaming. Call with no argument to restore default. */
  setWorkingMessage(message?: string): void;

  /** Show or hide the built-in interactive working loader row during streaming. */
  setWorkingVisible(visible: boolean): void;

  /**
   * Configure the interactive working indicator shown during streaming.
   *
   * - Omit the argument to restore the default animated spinner.
   * - Use `frames: ["●"]` for a static indicator.
   * - Use `frames: []` to hide the indicator entirely.
   * - Custom frames are rendered as provided, so extensions must add their own colors.
   */
  setWorkingIndicator(options?: WorkingIndicatorOptions): void;

  /** Set the label shown for hidden thinking blocks. Call with no argument to restore default. */
  setHiddenThinkingLabel(label?: string): void;

  /** Set a widget to display above or below the editor. Accepts string array or component factory. */
  setWidget(key: string, content: string[] | undefined, options?: ExtensionWidgetOptions): void;
  setWidget(
    key: string,
    content: ((tui: TUI, theme: Theme) => Component & { dispose?(): void }) | undefined,
    options?: ExtensionWidgetOptions,
  ): void;

  /** Set a custom footer component, or undefined to hand the row back to the
   * built-in statusline.
   *
   * There is one footer row, and the statusline claims it at session start, so
   * a custom footer replaces the statusline for as long as it is installed and
   * `setFooter(undefined)` brings the statusline back.
   *
   * The factory receives a FooterDataProvider for data not otherwise accessible:
   * git branch and extension statuses from setStatus(). Token stats, model info,
   * etc. are available via ctx.sessionManager and ctx.model.
   */
  setFooter(
    factory:
      | ((
          tui: TUI,
          theme: Theme,
          footerData: ReadonlyFooterDataProvider,
        ) => Component & { dispose?(): void })
      | undefined,
  ): void;

  /** Set a custom header component (shown at startup, above chat), or undefined to restore the built-in header. */
  setHeader(
    factory: ((tui: TUI, theme: Theme) => Component & { dispose?(): void }) | undefined,
  ): void;

  /** Set the terminal window/tab title. */
  setTitle(title: string): void;

  /** Show a custom component with keyboard focus. */
  custom<T>(
    factory: (
      tui: TUI,
      theme: Theme,
      keybindings: KeybindingsManager,
      done: (result: T) => void,
    ) => (Component & { dispose?(): void }) | Promise<Component & { dispose?(): void }>,
    options?: {
      overlay?: boolean;
      /** Overlay positioning/sizing options. Can be static or a function for dynamic updates. */
      overlayOptions?: OverlayOptions | (() => OverlayOptions);
      /** Called with the overlay handle after the overlay is shown. Use to control visibility. */
      onHandle?: (handle: OverlayHandle) => void;
    },
  ): Promise<T>;

  /**
   * Route a framed board through package-owned TUI, dialog, or headless
   * lifecycle. Optional: an older host may not provide it, so feature-detect
   * (`typeof ctx.ui.runBoard === "function"`) and fall back to `custom`.
   */
  runBoard?<T>(options: ExtensionBoardOptions<T>): Promise<BoardRun<T>>;

  /** Read host-owned provider-usage state without exposing ledger storage or credentials. */
  readUsageSnapshot: UsageSnapshotReader;

  /** Paste text into the editor, triggering paste handling (collapse for large content). */
  pasteToEditor(text: string): void;

  /** Set the text in the core input editor. */
  setEditorText(text: string): void;

  /** Get the current text from the core input editor. */
  getEditorText(): string;

  /** Show a multi-line editor for text editing. */
  editor(title: string, prefill?: string): Promise<string | undefined>;

  /** Stack additional autocomplete behavior on top of the built-in provider. */
  addAutocompleteProvider(factory: AutocompleteProviderFactory): void;

  /**
   * Set a custom editor component via factory function.
   * Pass undefined to restore the default editor.
   *
   * The factory receives:
   * - `theme`: EditorTheme for styling borders and autocomplete
   * - `keybindings`: KeybindingsManager for app-level keybindings
   *
   * For full app keybinding support (escape, ctrl+d, model switching, etc.),
   * extend `CustomEditor` from `@synthryn/sypi-coding-agent` and call
   * `super.handleInput(data)` for keys you don't handle.
   *
   * @example
   * ```ts
   * import { CustomEditor } from "@synthryn/sypi-coding-agent";
   *
   * class VimEditor extends CustomEditor {
   *   private mode: "normal" | "insert" = "insert";
   *
   *   handleInput(data: string): void {
   *     if (this.mode === "normal") {
   *       // Handle vim normal mode keys...
   *       if (data === "i") { this.mode = "insert"; return; }
   *     }
   *     super.handleInput(data);  // App keybindings + text editing
   *   }
   * }
   *
   * ctx.ui.setEditorComponent((tui, theme, keybindings) =>
   *   new VimEditor(tui, theme, keybindings)
   * );
   * ```
   */
  setEditorComponent(factory: EditorFactory | undefined): void;

  /** Get the currently configured custom editor factory, or undefined when using the default editor. */
  getEditorComponent(): EditorFactory | undefined;

  /** Get the current theme for styling. */
  readonly theme: Theme;

  /** Get all available themes with their names and file paths. */
  getAllThemes(): { name: string; path: string | undefined }[];

  /** Load a theme by name without switching to it. Returns undefined if not found. */
  getTheme(name: string): Theme | undefined;

  /** Set the current theme by name or Theme object. */
  setTheme(theme: string | Theme): { success: boolean; error?: string };

  /** Get current tool output expansion state. */
  getToolsExpanded(): boolean;

  /** Set tool output expansion state. */
  setToolsExpanded(expanded: boolean): void;
}

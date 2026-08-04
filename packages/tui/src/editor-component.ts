import type { AutocompleteProvider } from "./autocomplete.ts";
import type { Component } from "./tui.ts";

export interface EditorPasteReference {
  readonly id: number;
  readonly content: string;
}

export interface EditorDraftSnapshot {
  readonly text: string;
  readonly expandedText: string;
  readonly cursor: Readonly<{ line: number; col: number }>;
  readonly pasteReferences: readonly EditorPasteReference[];
}

/**
 * Interface for custom editor components.
 *
 * This allows extensions to provide their own editor implementation
 * (e.g., vim mode, emacs mode, custom keybindings) while maintaining
 * compatibility with the core application.
 */
export interface EditorComponent extends Component {
  // =========================================================================
  // Core text access (required)
  // =========================================================================

  /** Get the current text content */
  getText(): string;

  /** Set the text content */
  setText(text: string): void;

  /** Handle raw terminal input (key presses, paste sequences, etc.) */
  handleInput(data: string): void;

  // =========================================================================
  // Callbacks (required)
  // =========================================================================

  /** Called when user submits (e.g., Enter key) */
  onSubmit?: (text: string) => void;

  /** Called when text changes */
  onChange?: (text: string) => void;

  // =========================================================================
  // History support (optional)
  // =========================================================================

  /** Add text to history for up/down navigation */
  addToHistory?(text: string): void;

  // =========================================================================
  // Advanced text manipulation (optional)
  // =========================================================================

  /** Insert text at current cursor position */
  insertTextAtCursor?(text: string): void;

  /**
   * Get text with any markers expanded (e.g., paste markers).
   * Falls back to getText() if not implemented.
   */
  getExpandedText?(): string;

  /** Capture a typed draft for a transactional editor replacement. */
  captureDraftSnapshot?(): EditorDraftSnapshot;

  /** Restore a draft captured from another editor. */
  restoreDraftSnapshot?(snapshot: EditorDraftSnapshot): void;

  // =========================================================================
  // Autocomplete support (optional)
  // =========================================================================

  /** Set the autocomplete provider */
  setAutocompleteProvider?(provider: AutocompleteProvider): void;

  /** Whether an autocomplete surface (e.g. the slash palette) is open. */
  isShowingAutocomplete?(): boolean;

  /**
   * Re-run the autocomplete request for the current text context after a
   * transactional editor replacement, so an open palette survives the swap.
   */
  retriggerAutocomplete?(): void;

  // =========================================================================
  // Appearance (optional)
  // =========================================================================

  /** Border color function */
  borderColor?: (str: string) => string;

  /** Set horizontal padding */
  setPaddingX?(padding: number): void;

  /** Set max visible items in autocomplete dropdown */
  setAutocompleteMaxVisible?(maxVisible: number): void;

  /** Stop pending work before a replaced editor leaves the active surface. */
  dispose?(): void;
}

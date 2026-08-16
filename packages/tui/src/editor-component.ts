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
 * Extensions can provide custom editor implementations, such as vim mode,
 * emacs mode, or custom keybindings, while retaining core compatibility.
 */
export interface EditorComponent extends Component {
  getText(): string;

  setText(text: string): void;

  /** Handle raw terminal input (key presses, paste sequences, etc.) */
  handleInput(data: string): void;

  /** Called when user submits (e.g., Enter key) */
  onSubmit?: (text: string) => void;

  onChange?: (text: string) => void;

  /** Update the optional persistent goal decoration shown by the composer. */
  setGoal?(goal: string | undefined): void;

  /** Add text to history for up/down navigation */
  addToHistory?(text: string): void;

  /** Bound in-memory prompt recall; zero disables it. */
  setHistoryLimit?(limit: number): void;

  getHistoryLimit?(): number;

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

  setAutocompleteProvider?(provider: AutocompleteProvider): void;

  /** Whether an autocomplete surface (e.g. the slash palette) is open. */
  isShowingAutocomplete?(): boolean;

  /**
   * Re-run the autocomplete request for the current text context after a
   * transactional editor replacement, so an open palette survives the swap.
   */
  retriggerAutocomplete?(): void;

  borderColor?: (str: string) => string;

  setPaddingX?(padding: number): void;

  /** Set max visible items in the autocomplete dropdown */
  setAutocompleteMaxVisible?(maxVisible: number): void;

  /** Stop pending work before a replaced editor leaves the active surface. */
  dispose?(): void;
}

import {
  DocumentInputError,
  documentError,
  failure,
  success,
  type DocumentError,
  type DocumentRange,
  type DocumentResult,
} from "./document-source.ts";
import { DocumentEditorController, type DocumentEditorSnapshot } from "./document-editor.ts";
import {
  textCommand,
  type DeleteKind,
  type MovementKind,
  type TextCommand,
} from "./text-input-commands.ts";
import {
  documentInputBoundary,
  documentInputLineBoundary,
  documentInputValidateCompositionCursor,
  documentInputValidateCompositionSelection,
  documentInputValidateOffset,
  documentInputWordBoundary,
  moveDocumentInput,
  type DocumentInputNavigationState,
} from "./document-editor-input-navigation.ts";
import {
  boundedOption,
  boundedViewport,
  isCompositionCommand,
  isCompositionSafeCommand,
  isDelete,
  isMovement,
  sameInputSnapshot,
  type CompositionCommand,
  type CompositionEndCommand,
  type CompositionStartCommand,
  type CompositionUpdateCommand,
} from "./document-editor-input-helpers.ts";
import type {
  DocumentEditorInputClipboardWriter,
  DocumentEditorInputControllerOptions,
  DocumentEditorInputDispatch,
  DocumentEditorInputSnapshot,
  DocumentEditorInputViewport,
} from "./document-editor-input-types.ts";
import type { ControllerInput } from "./shared.ts";

export const MAX_DOCUMENT_INPUT_HISTORY = 256;
export const MAX_DOCUMENT_INPUT_VALUE_LENGTH = 65_536;
export const MAX_DOCUMENT_INPUT_VIEWPORT_DIMENSION = 65_536;

export type {
  DocumentEditorInputClipboardWriter,
  DocumentEditorInputControllerOptions,
  DocumentEditorInputDispatch,
  DocumentEditorInputSnapshot,
  DocumentEditorInputViewport,
} from "./document-editor-input-types.ts";

interface HistoryEntry {
  readonly beforeRange: DocumentRange;
  readonly beforeText: string;
  readonly afterRange: DocumentRange;
  readonly afterText: string;
  readonly cursorBefore: number;
  readonly anchorBefore: number;
  readonly cursorAfter: number;
  readonly anchorAfter: number;
  readonly revisionAfter: bigint;
}

/**
 * Bounded keyboard/selection adapter for a virtual document.
 *
 * The document controller stays source-oriented and does not materialize a
 * whole file. This adapter owns only caret state and bounded edit history;
 * undo/redo refuses to replay after an unrelated document revision.
 */
export class DocumentEditorInputController {
  readonly #editor: DocumentEditorController;
  readonly #maxHistory: number;
  #cursor: number;
  #anchor: number;
  #preferredColumn: number | undefined;
  #focused = false;
  #undoStack: HistoryEntry[] = [];
  #redoStack: HistoryEntry[] = [];
  #composition: {
    start: number;
    end: number;
    text: string;
    cursor: number;
    selectionStart: number;
    selectionEnd: number;
    revision: bigint;
  } | null = null;
  #compositionInvalidated = false;
  #historyInvalidated = false;
  #viewport: DocumentEditorInputViewport;
  #snapshot: DocumentEditorInputSnapshot;
  #listeners: Array<(snapshot: DocumentEditorInputSnapshot) => void> = [];
  #listenerFailure: DocumentError | null = null;
  #disposed = false;
  #mutating = false;
  #notifying = false;
  readonly #unsubscribeEditor: () => void;

  constructor(editor: DocumentEditorController);
  constructor(options: DocumentEditorInputControllerOptions);
  constructor(editorOrOptions: DocumentEditorController | DocumentEditorInputControllerOptions) {
    const options =
      editorOrOptions instanceof DocumentEditorController
        ? { editor: editorOrOptions }
        : editorOrOptions;
    this.#editor = options.editor;
    this.#maxHistory = boundedOption(
      options.maxHistory ?? MAX_DOCUMENT_INPUT_HISTORY,
      0,
      MAX_DOCUMENT_INPUT_HISTORY,
      "maxHistory",
    );
    this.#viewport = boundedViewport(options.viewport);
    this.#cursor = options.cursor ?? 0;
    this.#anchor = options.selectionEnd ?? options.selectionStart ?? this.#cursor;
    if (options.selectionStart !== undefined) this.#anchor = options.selectionStart;
    if (options.selectionEnd !== undefined) this.#cursor = options.selectionEnd;
    const initialCursor = documentInputValidateOffset(
      this.#editor,
      this.#cursor,
      "editor-input.constructor",
    );
    if (!initialCursor.ok) throw new DocumentInputError(initialCursor.error.remedy);
    const initialAnchor = documentInputValidateOffset(
      this.#editor,
      this.#anchor,
      "editor-input.constructor",
    );
    if (!initialAnchor.ok) throw new DocumentInputError(initialAnchor.error.remedy);
    this.#snapshot = this.makeSnapshot();
    this.#unsubscribeEditor = this.#editor.subscribe(() => this.onEditorSnapshot());
  }

  get editor(): DocumentEditorController {
    return this.#editor;
  }

  get snapshot(): DocumentEditorInputSnapshot {
    return this.#snapshot;
  }

  get listenerFailure(): DocumentError | null {
    return this.#listenerFailure;
  }

  subscribe(listener: (snapshot: DocumentEditorInputSnapshot) => void): () => void {
    if (this.#disposed) return () => undefined;
    if (this.#listeners.length >= 4_096) {
      throw new DocumentInputError("at most 4096 document editor input listeners are supported");
    }
    this.#listeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.#listeners.indexOf(listener);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  dispose(): DocumentResult<null> {
    if (this.#disposed) return success(null);
    if (this.#notifying) {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.dispose",
          ["a non-reentrant editor input operation"],
          ["listener notification in progress"],
          "dispose the editor input after the listener returns",
        ),
      );
    }
    this.#disposed = true;
    this.#unsubscribeEditor();
    this.#listeners = [];
    return success(null);
  }

  setCaret(offset: number): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.setCaret");
    if (!active.ok) return active;
    const valid = documentInputValidateOffset(this.#editor, offset, "editor-input.setCaret");
    if (!valid.ok) return valid;
    this.#cursor = offset;
    this.#anchor = offset;
    this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  setSelection(start: number, end: number): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.setSelection");
    if (!active.ok) return active;
    const validStart = documentInputValidateOffset(
      this.#editor,
      start,
      "editor-input.setSelection",
    );
    if (!validStart.ok) return validStart;
    const validEnd = documentInputValidateOffset(this.#editor, end, "editor-input.setSelection");
    if (!validEnd.ok) return validEnd;
    this.#anchor = start;
    this.#cursor = end;
    this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  resizeViewport(width: number, height: number): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.resize-viewport");
    if (!active.ok) return active;
    this.#viewport = boundedViewport({
      ...this.#viewport,
      width,
      height,
    });
    return this.commitInteraction();
  }

  scrollViewport(
    topLine: number,
    leftColumn = this.#viewport.leftColumn,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.scroll-viewport");
    if (!active.ok) return active;
    if (
      !Number.isSafeInteger(topLine) ||
      topLine < 0 ||
      topLine > MAX_DOCUMENT_INPUT_VIEWPORT_DIMENSION ||
      !Number.isSafeInteger(leftColumn) ||
      leftColumn < 0 ||
      leftColumn > MAX_DOCUMENT_INPUT_VIEWPORT_DIMENSION
    ) {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.scroll-viewport",
          ["non-negative bounded viewport offsets"],
          [`${String(topLine)},${String(leftColumn)}`],
          "provide bounded viewport offsets",
        ),
      );
    }
    this.#viewport = Object.freeze({ ...this.#viewport, topLine, leftColumn });
    return this.commitInteraction();
  }

  copy(): DocumentResult<string> {
    const active = this.active("editor-input.copy");
    if (!active.ok) return active;
    if (this.#composition !== null) {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.copy",
          ["no active composition"],
          ["active composition"],
          "end or cancel the composition before copying",
        ),
      );
    }
    const range = this.selectionRange();
    if (range.start === range.end) return success("");
    return this.#editor.readText(range);
  }

  cut(writer: DocumentEditorInputClipboardWriter): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.cut");
    if (!active.ok) return active;
    if (this.#composition !== null) {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.cut",
          ["no active composition"],
          ["active composition"],
          "end or cancel the composition before cutting",
        ),
      );
    }
    const range = this.selectionRange();
    if (range.start === range.end) return success(this.#snapshot);
    const copied = this.#editor.readText(range);
    if (!copied.ok) return copied;
    let accepted: boolean;
    try {
      accepted = writer(copied.value) === true;
    } catch {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.cut",
          ["a non-throwing clipboard writer"],
          ["clipboard writer threw"],
          "return true only after accepting the selected text",
        ),
      );
    }
    if (!accepted) return success(this.#snapshot);
    return this.insertRange(range, "", this.#cursor, this.#anchor);
  }

  dispatch(input: ControllerInput): DocumentResult<DocumentEditorInputDispatch> {
    const active = this.active("editor-input.dispatch");
    if (!active.ok) return active;
    const parsed = textCommand(input);
    if (!parsed.ok) {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.dispatch",
          parsed.error.expected,
          parsed.error.received,
          parsed.error.remedy,
        ),
      );
    }
    const before = this.#snapshot;
    const result = this.dispatchCommand(parsed.value);
    if (!result.ok) return result;
    return success(
      Object.freeze({
        commandId: parsed.value.commandId,
        changed: !sameInputSnapshot(before, result.value.snapshot),
        activated: result.value.activated,
        snapshot: result.value.snapshot,
      }),
    );
  }

  private dispatchCommand(command: TextCommand): DocumentResult<{
    readonly activated: boolean;
    readonly snapshot: DocumentEditorInputSnapshot;
  }> {
    if (this.#composition !== null && !isCompositionSafeCommand(command)) {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.dispatch",
          ["composition update, end, or cancel while composing"],
          [command.kind],
          "end or cancel the composition before editing",
        ),
      );
    }
    if (command.kind === "focus" || command.kind === "blur") {
      const activated = command.kind === "focus";
      if (!activated && this.#composition !== null) {
        this.#composition = null;
        this.#compositionInvalidated = false;
      }
      this.#focused = activated;
      const next = this.commitInteraction();
      return next.ok ? success({ activated, snapshot: next.value }) : next;
    }
    const next = this.dispatchEditingCommand(command);
    return next.ok ? success({ activated: false, snapshot: next.value }) : next;
  }

  private dispatchEditingCommand(
    command: TextCommand,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    if (command.kind === "insert" || command.kind === "paste") return this.insert(command.text);
    if (isCompositionCommand(command)) {
      return this.dispatchComposition(command);
    }
    if (command.kind === "undo") return this.undo();
    if (command.kind === "redo") return this.redo();
    if (command.kind === "select-all") {
      this.#anchor = 0;
      this.#cursor = this.#editor.snapshot.length;
      this.#preferredColumn = undefined;
      return this.commitInteraction();
    }
    if (command.kind === "clear-selection") {
      this.#anchor = this.#cursor;
      this.#preferredColumn = undefined;
      return this.commitInteraction();
    }
    if (isMovement(command)) return this.move(command.kind, command.extend);
    if (isDelete(command)) return this.delete(command.kind);
    return failure(
      documentError(
        "unsupported",
        "editor-input.dispatch",
        ["a bounded editing command"],
        ["composition"],
        "route IME composition through a composition-aware input adapter",
      ),
    );
  }

  private dispatchComposition(
    command: CompositionCommand,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    if (command.kind === "composition-start") return this.startComposition(command);
    if (command.kind === "composition-update") return this.updateComposition(command);
    if (command.kind === "composition-end") return this.endComposition(command);
    this.#composition = null;
    this.#compositionInvalidated = false;
    return this.commitInteraction();
  }

  private startComposition(
    command: CompositionStartCommand,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    if (this.#composition !== null) {
      return failure(
        documentError(
          "invalid-input",
          "editor-input.composition-start",
          ["no active composition"],
          ["active composition"],
          "update or cancel the active composition before starting another",
        ),
      );
    }
    const text = command.text ?? "";
    const cursor = documentInputValidateCompositionCursor(
      command.compositionCursor,
      text,
      "editor-input.composition-start",
    );
    if (!cursor.ok) return cursor;
    const selection = documentInputValidateCompositionSelection(
      command.compositionSelectionStart ?? cursor.value,
      command.compositionSelectionEnd ?? cursor.value,
      text,
      "editor-input.composition-start",
    );
    if (!selection.ok) return selection;
    this.#compositionInvalidated = false;
    this.#composition = {
      start: Math.min(this.#anchor, this.#cursor),
      end: Math.max(this.#anchor, this.#cursor),
      text,
      cursor: cursor.value,
      ...selection.value,
      revision: this.#editor.snapshot.revision,
    };
    return this.commitInteraction();
  }

  private updateComposition(
    command: CompositionUpdateCommand,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    const cursor = documentInputValidateCompositionCursor(
      command.compositionCursor,
      command.text,
      "editor-input.composition-update",
    );
    if (!cursor.ok) return cursor;
    const selection = documentInputValidateCompositionSelection(
      command.compositionSelectionStart ?? cursor.value,
      command.compositionSelectionEnd ?? cursor.value,
      command.text,
      "editor-input.composition-update",
    );
    if (!selection.ok) return selection;
    if (this.#composition === null) {
      this.#compositionInvalidated = false;
      this.#composition = {
        start: Math.min(this.#anchor, this.#cursor),
        end: Math.max(this.#anchor, this.#cursor),
        text: command.text,
        cursor: cursor.value,
        ...selection.value,
        revision: this.#editor.snapshot.revision,
      };
    } else {
      const revision = this.requireCompositionRevision("editor-input.composition-update");
      if (!revision.ok) return revision;
      this.#composition = {
        ...this.#composition,
        text: command.text,
        cursor: cursor.value,
        ...selection.value,
      };
    }
    return this.commitInteraction();
  }

  private endComposition(
    command: CompositionEndCommand,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    const text = command.text ?? this.#composition?.text ?? "";
    if (this.#compositionInvalidated) {
      this.#compositionInvalidated = false;
      this.#composition = null;
      return failure(
        documentError(
          "stale-revision",
          "editor-input.composition-end",
          ["the document revision captured when composition started"],
          [String(this.#editor.snapshot.revision)],
          "restart the composition against the current document",
        ),
      );
    }
    if (this.#composition !== null) {
      const revision = this.requireCompositionRevision("editor-input.composition-end");
      if (!revision.ok) return revision;
    }
    const validCursor = documentInputValidateCompositionCursor(
      command.compositionCursor,
      text,
      "editor-input.composition-end",
    );
    if (!validCursor.ok) return validCursor;
    const validSelection = documentInputValidateCompositionSelection(
      command.compositionSelectionStart ?? validCursor.value,
      command.compositionSelectionEnd ?? validCursor.value,
      text,
      "editor-input.composition-end",
    );
    if (!validSelection.ok) return validSelection;
    if (this.#composition !== null) {
      this.#anchor = this.#composition.start;
      this.#cursor = this.#composition.end;
    }
    this.#composition = null;
    return this.insert(text, validCursor.value);
  }

  undo(): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.undo");
    if (!active.ok) return active;
    const entry = this.#undoStack.at(-1);
    if (entry === undefined) return success(this.#snapshot);
    const revision = this.requireRevision(entry.revisionAfter, "editor-input.undo");
    if (!revision.ok) return revision;
    const result = this.replace(entry.afterRange, entry.beforeText, entry.revisionAfter);
    if (!result.ok) return result;
    this.#undoStack.pop();
    this.#redoStack.push(Object.freeze({ ...entry, revisionAfter: result.value.revision }));
    const previous = this.#undoStack.at(-1);
    if (previous !== undefined) {
      this.#undoStack[this.#undoStack.length - 1] = Object.freeze({
        ...previous,
        revisionAfter: result.value.revision,
      });
    }
    this.#cursor = entry.cursorBefore;
    this.#anchor = entry.anchorBefore;
    this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  redo(): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.redo");
    if (!active.ok) return active;
    const entry = this.#redoStack.at(-1);
    if (entry === undefined) return success(this.#snapshot);
    const revision = this.requireRevision(entry.revisionAfter, "editor-input.redo");
    if (!revision.ok) return revision;
    const result = this.replace(entry.beforeRange, entry.afterText, entry.revisionAfter);
    if (!result.ok) return result;
    this.#redoStack.pop();
    this.#undoStack.push(Object.freeze({ ...entry, revisionAfter: result.value.revision }));
    const next = this.#redoStack.at(-1);
    if (next !== undefined) {
      this.#redoStack[this.#redoStack.length - 1] = Object.freeze({
        ...next,
        revisionAfter: result.value.revision,
      });
    }
    this.#cursor = entry.cursorAfter;
    this.#anchor = entry.anchorAfter;
    this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  private insert(
    text: string,
    compositionCursor = text.length,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    return this.insertRange(
      this.selectionRange(),
      text,
      this.#cursor,
      this.#anchor,
      compositionCursor,
    );
  }

  private insertRange(
    range: DocumentRange,
    text: string,
    cursorBefore: number,
    anchorBefore: number,
    compositionCursor = text.length,
  ): DocumentResult<DocumentEditorInputSnapshot> {
    const before = this.#editor.readText(range);
    if (!before.ok) return before;
    if (this.#historyInvalidated) {
      this.#undoStack = [];
      this.#redoStack = [];
      this.#historyInvalidated = false;
    }
    const result = this.replace(range, text);
    if (!result.ok) return result;
    if (result.value.revision === this.#snapshot.revision) return success(this.#snapshot);
    const cursor = range.start + compositionCursor;
    this.pushHistory({
      beforeRange: range,
      beforeText: before.value,
      afterRange: { start: range.start, end: range.start + text.length },
      afterText: text,
      cursorBefore,
      anchorBefore,
      cursorAfter: cursor,
      anchorAfter: cursor,
      revisionAfter: result.value.revision,
    });
    this.#cursor = cursor;
    this.#anchor = cursor;
    this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  private delete(kind: DeleteKind): DocumentResult<DocumentEditorInputSnapshot> {
    const selectedStart = Math.min(this.#anchor, this.#cursor);
    const selectedEnd = Math.max(this.#anchor, this.#cursor);
    if (selectedStart !== selectedEnd) return this.insert("");
    let range: DocumentRange;
    if (kind === "delete-backward") {
      const start = documentInputBoundary(this.#editor, this.#cursor, "left");
      if (!start.ok) return start;
      range = { start: start.value, end: this.#cursor };
    } else if (kind === "delete-forward") {
      const end = documentInputBoundary(this.#editor, this.#cursor, "right");
      if (!end.ok) return end;
      range = { start: this.#cursor, end: end.value };
    } else if (kind === "delete-word-backward") {
      const start = documentInputWordBoundary(this.#editor, this.#cursor, "left");
      if (!start.ok) return start;
      range = { start: start.value, end: this.#cursor };
    } else if (kind === "delete-word-forward") {
      const end = documentInputWordBoundary(this.#editor, this.#cursor, "right");
      if (!end.ok) return end;
      range = { start: this.#cursor, end: end.value };
    } else if (kind === "delete-line-backward") {
      const start = documentInputLineBoundary(this.#editor, this.#cursor, "start");
      if (!start.ok) return start;
      range = { start: start.value, end: this.#cursor };
    } else {
      const end = documentInputLineBoundary(this.#editor, this.#cursor, "end");
      if (!end.ok) return end;
      range = { start: this.#cursor, end: end.value };
    }
    const validStart = documentInputValidateOffset(
      this.#editor,
      range.start,
      "editor-input.delete",
    );
    if (!validStart.ok) return validStart;
    const validEnd = documentInputValidateOffset(this.#editor, range.end, "editor-input.delete");
    if (!validEnd.ok) return validEnd;
    return this.insertRange(range, "", this.#cursor, this.#anchor);
  }

  private selectionRange(): DocumentRange {
    return {
      start: Math.min(this.#anchor, this.#cursor),
      end: Math.max(this.#anchor, this.#cursor),
    };
  }

  private move(kind: MovementKind, extend: boolean): DocumentResult<DocumentEditorInputSnapshot> {
    const result = moveDocumentInput(
      this.#editor,
      {
        cursor: this.#cursor,
        anchor: this.#anchor,
        preferredColumn: this.#preferredColumn,
      } satisfies DocumentInputNavigationState,
      kind,
      extend,
    );
    if (!result.ok) return result;
    this.#cursor = result.value.cursor;
    this.#anchor = result.value.anchor;
    this.#preferredColumn = result.value.preferredColumn;
    return this.commitInteraction();
  }

  private replace(
    range: DocumentRange,
    text: string,
    expectedRevision?: bigint,
  ): DocumentResult<DocumentEditorSnapshot> {
    this.#mutating = true;
    try {
      return this.#editor.replace(range, text, expectedRevision);
    } finally {
      this.#mutating = false;
    }
  }

  private requireRevision(revision: bigint, operation: string): DocumentResult<true> {
    return this.#editor.snapshot.revision === revision
      ? success(true)
      : failure(
          documentError(
            "stale-revision",
            operation,
            [String(revision)],
            [String(this.#editor.snapshot.revision)],
            "refresh the editor input after an unrelated document edit",
          ),
        );
  }

  private requireCompositionRevision(operation: string): DocumentResult<true> {
    const revision = this.#composition?.revision;
    if (revision === undefined) return success(true);
    return this.requireRevision(revision, operation);
  }

  private pushHistory(entry: HistoryEntry): void {
    this.#redoStack = [];
    if (this.#maxHistory === 0) return;
    this.#undoStack.push(Object.freeze(entry));
    if (this.#undoStack.length > this.#maxHistory) this.#undoStack.shift();
  }

  private active(operation: string): DocumentResult<true> {
    if (this.#disposed) {
      return failure(
        documentError(
          "disposed",
          operation,
          ["an active document editor input"],
          ["disposed"],
          "create a new document editor input before dispatching work",
        ),
      );
    }
    if (this.#notifying) {
      return failure(
        documentError(
          "invalid-input",
          operation,
          ["a non-reentrant editor input operation"],
          ["listener notification in progress"],
          "schedule the editor input operation after the listener returns",
        ),
      );
    }
    return success(true);
  }

  private commitInteraction(): DocumentResult<DocumentEditorInputSnapshot> {
    this.#snapshot = this.makeSnapshot();
    this.notify();
    return success(this.#snapshot);
  }

  private makeSnapshot(): DocumentEditorInputSnapshot {
    const editor = this.#editor.snapshot;
    const value = this.smallValue();
    return Object.freeze({
      kind: "document-editor-input" as const,
      generation: editor.generation,
      revision: editor.revision,
      status: "active" as const,
      length: editor.length,
      lineCount: editor.lineCount,
      cursor: this.#cursor,
      selectionStart: Math.min(this.#anchor, this.#cursor),
      selectionEnd: Math.max(this.#anchor, this.#cursor),
      selectedLength: Math.abs(this.#cursor - this.#anchor),
      focused: this.#focused,
      ...(value === undefined ? {} : { value }),
      viewport: this.#viewport,
      canUndo: this.#undoStack.length > 0,
      canRedo: this.#redoStack.length > 0,
      composition:
        this.#composition === null
          ? null
          : Object.freeze({
              start: Math.min(this.#composition.start, this.#composition.end),
              end: Math.max(this.#composition.start, this.#composition.end),
              text: this.#composition.text,
              cursor: this.#composition.cursor,
              selectionStart: this.#composition.selectionStart,
              selectionEnd: this.#composition.selectionEnd,
            }),
    });
  }

  private smallValue(): string | undefined {
    const length = this.#editor.snapshot.length;
    if (length > MAX_DOCUMENT_INPUT_VALUE_LENGTH) return undefined;
    const result = this.#editor.readText({ start: 0, end: length });
    return result.ok ? result.value : undefined;
  }

  private onEditorSnapshot(): void {
    if (this.#disposed || this.#mutating) return;
    const length = this.#editor.snapshot.length;
    this.#cursor = Math.min(this.#cursor, length);
    this.#anchor = Math.min(this.#anchor, length);
    this.#historyInvalidated = true;
    if (this.#composition !== null) this.#compositionInvalidated = true;
    this.#composition = null;
    this.#snapshot = this.makeSnapshot();
    this.notify();
  }

  private notify(): void {
    const listeners = this.#listeners.slice();
    this.#notifying = true;
    try {
      for (const listener of listeners) {
        try {
          listener(this.#snapshot);
        } catch (cause: unknown) {
          this.#listenerFailure ??= Object.freeze({
            ...documentError(
              "listener-failed",
              "editor-input.notify",
              ["a non-throwing subscriber"],
              [cause instanceof Error ? cause.name : typeof cause],
              "repair or remove the subscriber before dispatching again",
            ),
            code: "listener-failed" as const,
          });
          const index = this.#listeners.indexOf(listener);
          if (index >= 0) this.#listeners.splice(index, 1);
        }
      }
    } finally {
      this.#notifying = false;
    }
  }
}

export type { DocumentEditorSnapshot };

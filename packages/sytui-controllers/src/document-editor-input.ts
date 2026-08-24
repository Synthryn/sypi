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
  cursorBoundary,
  graphemeBoundaries,
  nextBoundary,
  previousBoundary,
} from "./text-input-graphemes.ts";
import type { ControllerInput } from "./shared.ts";

export const MAX_DOCUMENT_INPUT_HISTORY = 256;

export interface DocumentEditorInputControllerOptions {
  readonly editor: DocumentEditorController;
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly maxHistory?: number;
}

/** Accepts selected text before a document cut commits. */
export type DocumentEditorInputClipboardWriter = (text: string) => boolean | undefined;

export interface DocumentEditorInputSnapshot {
  readonly kind: "document-editor-input";
  readonly generation: bigint;
  readonly revision: bigint;
  readonly status: "active";
  readonly length: number;
  readonly lineCount: number | undefined;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectedLength: number;
  readonly focused: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly composition: Readonly<{
    readonly start: number;
    readonly end: number;
    readonly text: string;
  }> | null;
}

export interface DocumentEditorInputDispatch {
  readonly commandId: string;
  readonly changed: boolean;
  readonly activated: boolean;
  readonly snapshot: DocumentEditorInputSnapshot;
}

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
  #composition: { start: number; end: number; text: string } | null = null;
  #snapshot: DocumentEditorInputSnapshot;
  #listeners: Array<(snapshot: DocumentEditorInputSnapshot) => void> = [];
  #listenerFailure: DocumentError | null = null;
  #disposed = false;
  #mutating = false;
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
    this.#cursor = options.cursor ?? 0;
    this.#anchor = options.selectionEnd ?? options.selectionStart ?? this.#cursor;
    if (options.selectionStart !== undefined) this.#anchor = options.selectionStart;
    if (options.selectionEnd !== undefined) this.#cursor = options.selectionEnd;
    const initialCursor = this.validateOffset(this.#cursor, "editor-input.constructor");
    if (!initialCursor.ok) throw new DocumentInputError(initialCursor.error.remedy);
    const initialAnchor = this.validateOffset(this.#anchor, "editor-input.constructor");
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
    this.#disposed = true;
    this.#unsubscribeEditor();
    this.#listeners = [];
    return success(null);
  }

  setCaret(offset: number): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.setCaret");
    if (!active.ok) return active;
    const valid = this.validateOffset(offset, "editor-input.setCaret");
    if (!valid.ok) return valid;
    this.#cursor = offset;
    this.#anchor = offset;
    this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  setSelection(start: number, end: number): DocumentResult<DocumentEditorInputSnapshot> {
    const active = this.active("editor-input.setSelection");
    if (!active.ok) return active;
    const validStart = this.validateOffset(start, "editor-input.setSelection");
    if (!validStart.ok) return validStart;
    const validEnd = this.validateOffset(end, "editor-input.setSelection");
    if (!validEnd.ok) return validEnd;
    this.#anchor = start;
    this.#cursor = end;
    this.#preferredColumn = undefined;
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
    this.#anchor = range.start;
    this.#cursor = range.end;
    return this.insert("");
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
    const command = parsed.value;
    let next: DocumentResult<DocumentEditorInputSnapshot>;
    let activated = false;
    if (command.kind === "focus" || command.kind === "blur") {
      activated = command.kind === "focus";
      this.#focused = activated;
      next = this.commitInteraction();
    } else if (command.kind === "insert" || command.kind === "paste") {
      next = this.insert(command.text);
    } else if (command.kind === "composition-start") {
      this.#composition = { start: this.#anchor, end: this.#cursor, text: "" };
      next = this.commitInteraction();
    } else if (command.kind === "composition-update") {
      if (this.#composition === null) {
        this.#composition = { start: this.#anchor, end: this.#cursor, text: command.text };
      } else {
        this.#composition = { ...this.#composition, text: command.text };
      }
      next = this.commitInteraction();
    } else if (command.kind === "composition-end") {
      const text = command.text ?? this.#composition?.text ?? "";
      this.#composition = null;
      next = this.insert(text);
    } else if (command.kind === "composition-cancel") {
      this.#composition = null;
      next = this.commitInteraction();
    } else if (command.kind === "undo") {
      next = this.undo();
    } else if (command.kind === "redo") {
      next = this.redo();
    } else if (command.kind === "select-all") {
      this.#anchor = 0;
      this.#cursor = this.#editor.snapshot.length;
      this.#preferredColumn = undefined;
      next = this.commitInteraction();
    } else if (command.kind === "clear-selection") {
      this.#anchor = this.#cursor;
      this.#preferredColumn = undefined;
      next = this.commitInteraction();
    } else if (isMovement(command)) {
      next = this.move(command.kind, command.extend);
    } else if (isDelete(command)) {
      next = this.delete(command.kind);
    } else {
      next = failure(
        documentError(
          "unsupported",
          "editor-input.dispatch",
          ["a bounded editing command"],
          ["composition"],
          "route IME composition through a composition-aware input adapter",
        ),
      );
    }
    if (!next.ok) return next;
    return success(
      Object.freeze({
        commandId: command.commandId,
        changed: next.value !== before,
        activated,
        snapshot: next.value,
      }),
    );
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
    this.#cursor = entry.cursorAfter;
    this.#anchor = entry.anchorAfter;
    this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  private insert(text: string): DocumentResult<DocumentEditorInputSnapshot> {
    const range = {
      start: Math.min(this.#anchor, this.#cursor),
      end: Math.max(this.#anchor, this.#cursor),
    };
    const before = this.#editor.readText(range);
    if (!before.ok) return before;
    const result = this.replace(range, text);
    if (!result.ok) return result;
    if (result.value.revision === this.#snapshot.revision) return success(this.#snapshot);
    const cursor = range.start + text.length;
    this.pushHistory({
      beforeRange: range,
      beforeText: before.value,
      afterRange: { start: range.start, end: cursor },
      afterText: text,
      cursorBefore: this.#cursor,
      anchorBefore: this.#anchor,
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
      const start = this.boundary(this.#cursor, "left");
      if (!start.ok) return start;
      range = { start: start.value, end: this.#cursor };
    } else if (kind === "delete-forward") {
      const end = this.boundary(this.#cursor, "right");
      if (!end.ok) return end;
      range = { start: this.#cursor, end: end.value };
    } else if (kind === "delete-word-backward") {
      const start = this.wordBoundary(this.#cursor, "left");
      if (!start.ok) return start;
      range = { start: start.value, end: this.#cursor };
    } else if (kind === "delete-word-forward") {
      const end = this.wordBoundary(this.#cursor, "right");
      if (!end.ok) return end;
      range = { start: this.#cursor, end: end.value };
    } else if (kind === "delete-line-backward") {
      const start = this.lineBoundary(this.#cursor, "start");
      if (!start.ok) return start;
      range = { start: start.value, end: this.#cursor };
    } else {
      const end = this.lineBoundary(this.#cursor, "end");
      if (!end.ok) return end;
      range = { start: this.#cursor, end: end.value };
    }
    const validStart = this.validateOffset(range.start, "editor-input.delete");
    if (!validStart.ok) return validStart;
    const validEnd = this.validateOffset(range.end, "editor-input.delete");
    if (!validEnd.ok) return validEnd;
    this.#anchor = range.start;
    this.#cursor = range.end;
    return this.insert("");
  }

  private selectionRange(): DocumentRange {
    return {
      start: Math.min(this.#anchor, this.#cursor),
      end: Math.max(this.#anchor, this.#cursor),
    };
  }

  private move(kind: MovementKind, extend: boolean): DocumentResult<DocumentEditorInputSnapshot> {
    const hasSelection = this.#anchor !== this.#cursor;
    if (hasSelection && !extend) {
      const left =
        kind === "left" || kind === "word-left" || kind === "home" || kind === "document-home";
      this.#cursor = left
        ? Math.min(this.#anchor, this.#cursor)
        : Math.max(this.#anchor, this.#cursor);
      this.#anchor = this.#cursor;
      this.#preferredColumn = undefined;
      return this.commitInteraction();
    }
    let target: DocumentResult<number>;
    if (kind === "left") target = this.boundary(this.#cursor, "left");
    else if (kind === "right") target = this.boundary(this.#cursor, "right");
    else if (kind === "word-left") target = this.wordBoundary(this.#cursor, "left");
    else if (kind === "word-right") target = this.wordBoundary(this.#cursor, "right");
    else if (kind === "document-home") target = success(0);
    else if (kind === "document-end") target = success(this.#editor.snapshot.length);
    else if (kind === "home") target = this.lineBoundary(this.#cursor, "start");
    else if (kind === "end") target = this.lineBoundary(this.#cursor, "end");
    else target = this.verticalTarget(kind);
    if (!target.ok) return target;
    const validTarget = this.validateOffset(target.value, "editor-input.move");
    if (!validTarget.ok) return validTarget;
    this.#cursor = target.value;
    if (!extend) this.#anchor = target.value;
    if (kind !== "up" && kind !== "down") this.#preferredColumn = undefined;
    return this.commitInteraction();
  }

  private verticalTarget(kind: "up" | "down"): DocumentResult<number> {
    const start = this.lineBoundary(this.#cursor, "start");
    if (!start.ok) return start;
    const end = this.lineBoundary(this.#cursor, "end");
    if (!end.ok) return end;
    const column = this.#preferredColumn ?? this.#cursor - start.value;
    this.#preferredColumn = column;
    if (kind === "up") {
      if (start.value === 0) return success(0);
      const previousEnd = start.value - 1;
      const previousStart = this.lineBoundary(previousEnd, "start");
      if (!previousStart.ok) return previousStart;
      return success(Math.min(previousStart.value + column, previousEnd));
    }
    if (end.value >= this.#editor.snapshot.length) return success(end.value);
    const nextStart = end.value + 1;
    const nextEnd = this.lineBoundary(nextStart, "end");
    if (!nextEnd.ok) return nextEnd;
    return success(Math.min(nextStart + column, nextEnd.value));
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

  private boundary(offset: number, direction: "left" | "right"): DocumentResult<number> {
    if (offset === 0 || offset >= this.#editor.snapshot.length) return success(offset);
    const window = this.graphemeWindow(offset, "editor-input.boundary");
    if (!window.ok) return window;
    const local = offset - window.value.start;
    const exact = cursorBoundary(window.value.boundaries, local);
    if (exact !== local) return this.graphemeBoundaryFailure("editor-input.boundary", offset);
    if (direction === "left") {
      const previous = previousBoundary(window.value.boundaries, local);
      if (previous === 0 && window.value.start > 0) {
        return failure(this.navigationLimit("editor-input.boundary"));
      }
      return success(window.value.start + previous);
    }
    const next = nextBoundary(window.value.boundaries, local);
    if (
      next === window.value.end - window.value.start &&
      window.value.end < this.#editor.snapshot.length
    ) {
      return failure(this.navigationLimit("editor-input.boundary"));
    }
    return success(window.value.start + next);
  }

  private lineBoundary(offset: number, side: "start" | "end"): DocumentResult<number> {
    const limit = this.#editor.source.maxWindowLength;
    if (side === "start") {
      const start = Math.max(0, offset - limit);
      const text = this.#editor.readText({ start, end: offset });
      if (!text.ok) return text;
      const newline = text.value.lastIndexOf("\n");
      if (newline < 0 && start > 0) return failure(this.navigationLimit("editor-input.line-start"));
      return success(start + newline + 1);
    }
    const end = Math.min(this.#editor.snapshot.length, offset + limit);
    const text = this.#editor.readText({ start: offset, end });
    if (!text.ok) return text;
    const newline = text.value.indexOf("\n");
    if (newline < 0 && end < this.#editor.snapshot.length)
      return failure(this.navigationLimit("editor-input.line-end"));
    return success(offset + (newline < 0 ? text.value.length : newline));
  }

  private wordBoundary(offset: number, direction: "left" | "right"): DocumentResult<number> {
    const limit = this.#editor.source.maxWindowLength;
    if (direction === "left") {
      const start = Math.max(0, offset - limit);
      const text = this.#editor.readText({ start, end: offset });
      if (!text.ok) return text;
      let index = text.value.length;
      while (index > 0 && isWhitespace(text.value.charCodeAt(index - 1))) index -= 1;
      while (index > 0 && !isWhitespace(text.value.charCodeAt(index - 1))) index -= 1;
      if (index === 0 && start > 0) return failure(this.navigationLimit("editor-input.word-left"));
      return success(start + index);
    }
    const end = Math.min(this.#editor.snapshot.length, offset + limit);
    const text = this.#editor.readText({ start: offset, end });
    if (!text.ok) return text;
    let index = 0;
    while (index < text.value.length && isWhitespace(text.value.charCodeAt(index))) index += 1;
    while (index < text.value.length && !isWhitespace(text.value.charCodeAt(index))) index += 1;
    if (index === text.value.length && end < this.#editor.snapshot.length)
      return failure(this.navigationLimit("editor-input.word-right"));
    return success(offset + index);
  }

  private validateOffset(offset: number, operation: string): DocumentResult<true> {
    const length = this.#editor.snapshot.length;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > length) {
      return failure(
        documentError(
          "invalid-input",
          operation,
          [`a UTF-16 offset within [0, ${length}]`],
          [String(offset)],
          "set the caret to a bounded document offset",
        ),
      );
    }
    if (offset === 0 || offset === length) return success(true);
    const window = this.graphemeWindow(offset, operation);
    if (!window.ok) return window;
    const local = offset - window.value.start;
    if (cursorBoundary(window.value.boundaries, local) !== local) {
      return failure(
        documentError(
          "invalid-input",
          operation,
          ["a Unicode grapheme boundary"],
          [String(offset)],
          "place the caret before or after the complete grapheme",
        ),
      );
    }
    if (
      (local === 0 && window.value.start > 0) ||
      (local === window.value.end - window.value.start && window.value.end < length)
    ) {
      return failure(this.navigationLimit(operation));
    }
    return success(true);
  }

  private graphemeWindow(
    offset: number,
    operation: string,
  ): DocumentResult<{
    readonly start: number;
    readonly end: number;
    readonly boundaries: readonly number[];
  }> {
    const length = this.#editor.snapshot.length;
    const limit = this.#editor.source.maxWindowLength;
    const half = Math.max(1, Math.floor(limit / 2));
    const start = Math.max(0, Math.min(offset - half, Math.max(0, length - limit)));
    const end = Math.min(length, start + limit);
    const text = this.#editor.readText({ start, end });
    if (!text.ok) return text;
    try {
      return success({ start, end, boundaries: graphemeBoundaries(text.value) });
    } catch (cause: unknown) {
      return failure(
        documentError(
          "invalid-input",
          operation,
          ["well-formed Unicode text"],
          [cause instanceof Error ? cause.name : typeof cause],
          "repair the document text before moving the caret",
        ),
      );
    }
  }

  private graphemeBoundaryFailure(operation: string, offset: number): DocumentResult<number> {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a Unicode grapheme boundary"],
        [String(offset)],
        "place the caret before or after the complete grapheme",
      ),
    );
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

  private pushHistory(entry: HistoryEntry): void {
    if (this.#maxHistory === 0) return;
    this.#undoStack.push(Object.freeze(entry));
    if (this.#undoStack.length > this.#maxHistory) this.#undoStack.shift();
    this.#redoStack = [];
  }

  private active(operation: string): DocumentResult<true> {
    return this.#disposed
      ? failure(
          documentError(
            "disposed",
            operation,
            ["an active document editor input"],
            ["disposed"],
            "create a new document editor input before dispatching work",
          ),
        )
      : success(true);
  }

  private commitInteraction(): DocumentResult<DocumentEditorInputSnapshot> {
    this.#snapshot = this.makeSnapshot();
    this.notify();
    return success(this.#snapshot);
  }

  private makeSnapshot(): DocumentEditorInputSnapshot {
    const editor = this.#editor.snapshot;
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
      canUndo: this.#undoStack.length > 0,
      canRedo: this.#redoStack.length > 0,
      composition:
        this.#composition === null
          ? null
          : Object.freeze({
              start: Math.min(this.#composition.start, this.#composition.end),
              end: Math.max(this.#composition.start, this.#composition.end),
              text: this.#composition.text,
            }),
    });
  }

  private onEditorSnapshot(): void {
    if (this.#disposed || this.#mutating) return;
    const length = this.#editor.snapshot.length;
    this.#cursor = Math.min(this.#cursor, length);
    this.#anchor = Math.min(this.#anchor, length);
    this.#redoStack = [];
    this.#composition = null;
    this.#snapshot = this.makeSnapshot();
    this.notify();
  }

  private notify(): void {
    const listeners = this.#listeners.slice();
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
  }

  private navigationLimit(operation: string): DocumentError {
    return documentError(
      "limit-exceeded",
      operation,
      ["a navigation boundary within the bounded source window"],
      ["boundary not found"],
      "provide a smaller line or use a document range edit",
    );
  }
}

function isMovement(
  command: TextCommand,
): command is TextCommand & { readonly kind: MovementKind; readonly extend: boolean } {
  return [
    "left",
    "right",
    "word-left",
    "word-right",
    "home",
    "end",
    "document-home",
    "document-end",
    "up",
    "down",
  ].includes(command.kind);
}

function isDelete(
  command: TextCommand,
): command is TextCommand & { readonly kind: DeleteKind; readonly commandId: string } {
  return [
    "delete-backward",
    "delete-forward",
    "delete-word-backward",
    "delete-word-forward",
    "delete-line-backward",
    "delete-line-forward",
  ].includes(command.kind);
}

function isWhitespace(value: number): boolean {
  return value === 9 || value === 10 || value === 13 || value === 32 || value === 160;
}

function boundedOption(value: number, minimum: number, maximum: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new DocumentInputError(
      `${name} must be a bounded integer between ${minimum} and ${maximum}`,
    );
  }
  return value;
}

export type { DocumentEditorSnapshot };

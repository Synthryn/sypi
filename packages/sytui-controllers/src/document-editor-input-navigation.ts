import {
  documentError,
  failure,
  success,
  type DocumentError,
  type DocumentResult,
} from "./document-source.ts";
import type { DocumentEditorController } from "./document-editor.ts";
import {
  cursorBoundary,
  graphemeBoundaries,
  nextBoundary,
  previousBoundary,
} from "./text-input-graphemes.ts";
import type { MovementKind } from "./text-input-commands.ts";

const MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW = 65_536;

export interface DocumentInputNavigationState {
  readonly cursor: number;
  readonly anchor: number;
  readonly preferredColumn: number | undefined;
}

export function moveDocumentInput(
  editor: DocumentEditorController,
  state: DocumentInputNavigationState,
  kind: MovementKind,
  extend: boolean,
): DocumentResult<DocumentInputNavigationState> {
  const hasSelection = state.anchor !== state.cursor;
  if (hasSelection && !extend) {
    const left =
      kind === "left" || kind === "word-left" || kind === "home" || kind === "document-home";
    const cursor = left
      ? Math.min(state.anchor, state.cursor)
      : Math.max(state.anchor, state.cursor);
    return success({ cursor, anchor: cursor, preferredColumn: undefined });
  }
  let target: DocumentResult<number>;
  if (kind === "left") target = documentInputBoundary(editor, state.cursor, "left");
  else if (kind === "right") target = documentInputBoundary(editor, state.cursor, "right");
  else if (kind === "word-left") target = documentInputWordBoundary(editor, state.cursor, "left");
  else if (kind === "word-right") target = documentInputWordBoundary(editor, state.cursor, "right");
  else if (kind === "document-home") target = success(0);
  else if (kind === "document-end") target = success(editor.snapshot.length);
  else if (kind === "home") target = documentInputLineBoundary(editor, state.cursor, "start");
  else if (kind === "end") target = documentInputLineBoundary(editor, state.cursor, "end");
  else target = verticalTarget(editor, state, kind);
  if (!target.ok) return target;
  const validTarget = documentInputValidateOffset(editor, target.value, "editor-input.move");
  if (!validTarget.ok) return validTarget;
  const preferredColumn =
    kind === "up" || kind === "down"
      ? (state.preferredColumn ?? verticalColumn(editor, state.cursor))
      : undefined;
  return success({
    cursor: target.value,
    anchor: extend ? state.anchor : target.value,
    preferredColumn,
  });
}

function verticalColumn(editor: DocumentEditorController, offset: number): number {
  const start = documentInputLineBoundary(editor, offset, "start");
  return start.ok ? offset - start.value : 0;
}

function verticalTarget(
  editor: DocumentEditorController,
  state: DocumentInputNavigationState,
  kind: "up" | "down",
): DocumentResult<number> {
  const start = documentInputLineBoundary(editor, state.cursor, "start");
  if (!start.ok) return start;
  const end = documentInputLineBoundary(editor, state.cursor, "end");
  if (!end.ok) return end;
  const column = state.preferredColumn ?? state.cursor - start.value;
  if (kind === "up") {
    if (start.value === 0) return success(0);
    const previousEnd = start.value - 1;
    const previousStart = documentInputLineBoundary(editor, previousEnd, "start");
    if (!previousStart.ok) return previousStart;
    return success(Math.min(previousStart.value + column, previousEnd));
  }
  if (end.value >= editor.snapshot.length) return success(end.value);
  const nextStart = end.value + 1;
  const nextEnd = documentInputLineBoundary(editor, nextStart, "end");
  if (!nextEnd.ok) return nextEnd;
  return success(Math.min(nextStart + column, nextEnd.value));
}

export function documentInputBoundary(
  editor: DocumentEditorController,
  offset: number,
  direction: "left" | "right",
): DocumentResult<number> {
  if (offset === 0 || offset >= editor.snapshot.length) return success(offset);
  const window = documentInputGraphemeWindow(editor, offset, "editor-input.boundary");
  if (!window.ok) return window;
  const local = offset - window.value.start;
  if (cursorBoundary(window.value.boundaries, local) !== local) {
    return documentInputGraphemeBoundaryFailure("editor-input.boundary", offset);
  }
  if (direction === "left") {
    const previous = previousBoundary(window.value.boundaries, local);
    if (previous === 0 && window.value.start > 0) {
      return failure(documentInputNavigationLimit("editor-input.boundary"));
    }
    return success(window.value.start + previous);
  }
  const next = nextBoundary(window.value.boundaries, local);
  if (next === window.value.end - window.value.start && window.value.end < editor.snapshot.length) {
    return failure(documentInputNavigationLimit("editor-input.boundary"));
  }
  return success(window.value.start + next);
}

export function documentInputLineBoundary(
  editor: DocumentEditorController,
  offset: number,
  side: "start" | "end",
): DocumentResult<number> {
  const limit = Math.min(editor.source.maxWindowLength, MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW);
  if (side === "start") {
    const start = Math.max(0, offset - limit);
    const text = editor.readText({ start, end: offset });
    if (!text.ok) return text;
    const newline = text.value.lastIndexOf("\n");
    if (newline < 0 && start > 0)
      return failure(documentInputNavigationLimit("editor-input.line-start"));
    return success(start + newline + 1);
  }
  const end = Math.min(editor.snapshot.length, offset + limit);
  const text = editor.readText({ start: offset, end });
  if (!text.ok) return text;
  const newline = text.value.indexOf("\n");
  if (newline < 0 && end < editor.snapshot.length) {
    return failure(documentInputNavigationLimit("editor-input.line-end"));
  }
  return success(offset + (newline < 0 ? text.value.length : newline));
}

export function documentInputWordBoundary(
  editor: DocumentEditorController,
  offset: number,
  direction: "left" | "right",
): DocumentResult<number> {
  const limit = Math.min(editor.source.maxWindowLength, MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW);
  if (direction === "left") {
    const start = Math.max(0, offset - limit);
    const text = editor.readText({ start, end: offset });
    if (!text.ok) return text;
    let index = text.value.length;
    while (index > 0 && isWhitespace(text.value.charCodeAt(index - 1))) index -= 1;
    while (index > 0 && !isWhitespace(text.value.charCodeAt(index - 1))) index -= 1;
    if (index === 0 && start > 0)
      return failure(documentInputNavigationLimit("editor-input.word-left"));
    return success(start + index);
  }
  const end = Math.min(editor.snapshot.length, offset + limit);
  const text = editor.readText({ start: offset, end });
  if (!text.ok) return text;
  let index = 0;
  while (index < text.value.length && isWhitespace(text.value.charCodeAt(index))) index += 1;
  while (index < text.value.length && !isWhitespace(text.value.charCodeAt(index))) index += 1;
  if (index === text.value.length && end < editor.snapshot.length) {
    return failure(documentInputNavigationLimit("editor-input.word-right"));
  }
  return success(offset + index);
}

export function documentInputValidateOffset(
  editor: DocumentEditorController,
  offset: number,
  operation: string,
): DocumentResult<true> {
  const length = editor.snapshot.length;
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
  const window = documentInputGraphemeWindow(editor, offset, operation);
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
    return failure(documentInputNavigationLimit(operation));
  }
  return success(true);
}

export function documentInputValidateCompositionCursor(
  cursor: number | undefined,
  text: string,
  operation: string,
): DocumentResult<number> {
  const resolved = cursor ?? text.length;
  if (!Number.isSafeInteger(resolved) || resolved < 0 || resolved > text.length) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a UTF-16 cursor within the committed composition"],
        [String(resolved)],
        "provide a bounded composition cursor",
      ),
    );
  }
  let boundaries: readonly number[];
  try {
    boundaries = graphemeBoundaries(text);
  } catch (cause: unknown) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["well-formed Unicode composition text"],
        [cause instanceof Error ? cause.name : typeof cause],
        "repair the composition text before committing it",
      ),
    );
  }
  if (cursorBoundary(boundaries, resolved) !== resolved) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a Unicode grapheme boundary"],
        [String(resolved)],
        "place the composition cursor before or after the complete grapheme",
      ),
    );
  }
  return success(resolved);
}

export function documentInputValidateCompositionSelection(
  start: number | undefined,
  end: number | undefined,
  text: string,
  operation: string,
): DocumentResult<Readonly<{ readonly selectionStart: number; readonly selectionEnd: number }>> {
  const resolvedStart = documentInputValidateCompositionCursor(start, text, operation);
  if (!resolvedStart.ok) return resolvedStart;
  const resolvedEnd = documentInputValidateCompositionCursor(end, text, operation);
  if (!resolvedEnd.ok) return resolvedEnd;
  if (resolvedStart.value > resolvedEnd.value) {
    return failure(
      documentError(
        "invalid-input",
        operation,
        ["a non-reversed preedit selection"],
        [`${resolvedStart.value},${resolvedEnd.value}`],
        "provide a selection whose start does not exceed its end",
      ),
    );
  }
  return success(
    Object.freeze({ selectionStart: resolvedStart.value, selectionEnd: resolvedEnd.value }),
  );
}

function documentInputGraphemeWindow(
  editor: DocumentEditorController,
  offset: number,
  operation: string,
): DocumentResult<{
  readonly start: number;
  readonly end: number;
  readonly boundaries: readonly number[];
}> {
  const length = editor.snapshot.length;
  const limit = Math.min(editor.source.maxWindowLength, MAX_DOCUMENT_INPUT_NAVIGATION_WINDOW);
  const half = Math.max(1, Math.floor(limit / 2));
  const start = Math.max(0, Math.min(offset - half, Math.max(0, length - limit)));
  const end = Math.min(length, start + limit);
  const text = editor.readText({ start, end });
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

function documentInputGraphemeBoundaryFailure(
  operation: string,
  offset: number,
): DocumentResult<number> {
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

function documentInputNavigationLimit(operation: string): DocumentError {
  return documentError(
    "limit-exceeded",
    operation,
    ["a navigation boundary within the bounded source window"],
    ["boundary not found"],
    "provide a smaller line or use a document range edit",
  );
}

function isWhitespace(value: number): boolean {
  return value === 9 || value === 10 || value === 13 || value === 32 || value === 160;
}

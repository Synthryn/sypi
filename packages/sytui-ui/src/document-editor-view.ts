import {
  Input as NativeInput,
  View as NativeView,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import {
  MAX_DOCUMENT_LENGTH,
  MAX_DOCUMENT_WINDOW_LENGTH,
  MAX_DOCUMENT_WINDOW_LINES,
  DocumentEditorInputController,
  type DocumentEditorController,
  type DocumentError,
  type DocumentEditorSnapshot,
  type DocumentLine,
  type DocumentLineWindow,
} from "@sytui/controllers";
import {
  cells,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { createActionBinding } from "./actions.ts";
import { cleanProps } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

/** Upper bound for a materialized editor viewport dimension. */
export const MAX_DOCUMENT_EDITOR_VIEWPORT_DIMENSION = 65_536;

/** Defaults used by the document view until the host supplies its measured viewport. */
export const DEFAULT_DOCUMENT_EDITOR_VIEWPORT = Object.freeze({
  topLine: 0,
  leftColumn: 0,
  width: 80,
  height: 24,
});

export interface DocumentEditorViewport {
  /** First logical line requested from the document. */
  readonly topLine: number;
  /** First grapheme column exposed by the native input viewport. */
  readonly leftColumn: number;
  /** Width in terminal cells. */
  readonly width: number;
  /** Maximum number of lines materialized for this render. */
  readonly height: number;
}

export interface DocumentEditorViewportInput {
  readonly topLine?: number;
  readonly leftColumn?: number;
  readonly width?: number;
  readonly height?: number;
}

/** A line and UTF-16 column in the document's logical coordinate space. */
export interface DocumentEditorPosition {
  readonly line: number;
  readonly column: number;
}

/** A possibly reversed selection in logical document coordinates. */
export interface DocumentEditorSelection {
  readonly start: DocumentEditorPosition;
  readonly end: DocumentEditorPosition;
}

export interface DocumentEditorViewProps extends UICommonProps {
  /** Document source controller or its keyboard/selection interaction adapter. */
  readonly controller: DocumentEditorController | DocumentEditorInputController;
  readonly label?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly viewport?: DocumentEditorViewportInput;
  readonly caret?: DocumentEditorPosition;
  readonly selection?: DocumentEditorSelection;
  /** Command registered by the application for an undo transaction. */
  readonly undoCommandId?: string;
  /** Command registered by the application for a redo transaction. */
  readonly redoCommandId?: string;
  /** Command registered by the application for keyboard and wheel scrolling. */
  readonly scrollCommandId?: string;
  readonly saveCommandId?: string;
  readonly cancelCommandId?: string;
}

/**
 * Projects a bounded line window from a DocumentEditorController into the
 * native multiline input surface. The input only contains the admitted
 * window, never the complete document, so large documents stay virtual.
 *
 * The controller owns edits and history. Undo/redo/save/cancel are exposed as
 * action routes so an application can bind them to its own command registry.
 */
export const DocumentEditor: CatalogueComponent<DocumentEditorViewProps> = (
  props: DocumentEditorViewProps,
): UIElement => {
  const {
    children: _children,
    className: sourceClassName,
    controller,
    label = "document editor",
    placeholder,
    disabled = false,
    viewport: viewportInput,
    caret,
    selection,
    undoCommandId: suppliedUndoCommandId,
    redoCommandId: suppliedRedoCommandId,
    scrollCommandId = "document-editor.scroll",
    saveCommandId = "document-editor.save",
    cancelCommandId = "document-editor.cancel",
    bindings,
    ...rest
  } = props;
  const interactionController = inputControllerFor(controller);
  const undoCommandId =
    suppliedUndoCommandId ??
    (interactionController === undefined ? "document-editor.undo" : "input.undo");
  const redoCommandId =
    suppliedRedoCommandId ??
    (interactionController === undefined ? "document-editor.redo" : "input.redo");
  const documentController = documentControllerFor(controller);
  const interactionSnapshot = interactionController?.snapshot;
  const viewport = resolveViewport(viewportInput);
  const viewportError = validateViewport(viewport, documentController);
  if (viewportError !== undefined) return errorSurface(rest, sourceClassName, label, viewportError);

  const snapshot = documentController.snapshot;
  const window = readWindow(documentController, snapshot, viewport);
  if (!window.ok) return errorSurface(rest, sourceClassName, label, window.error);

  const content = joinLines(window.value.lines);
  if (!content.ok) return errorSurface(rest, sourceClassName, label, content.error);

  const positions = resolvePositions(
    window.value,
    content.value,
    snapshot,
    resolveCaret(caret, interactionSnapshot?.cursor, window.value, content.value),
    resolveSelection(selection, interactionSnapshot, window.value, content.value),
  );
  if (!positions.ok) return errorSurface(rest, sourceClassName, label, positions.error);

  const visualClassName = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-input"] : undefined,
    mergeUIClassName(disabled ? "dim fg-muted" : undefined, sourceClassName),
  );
  const editorWidth = rest.style?.layout?.width ?? cells(viewport.width);
  const editorHeight = rest.style?.layout?.height ?? cells(viewport.height);
  const editorViewport = Object.freeze({
    topLine: 0,
    leftColumn: viewport.leftColumn,
    width: viewport.width,
    height: viewport.height,
  });
  const documentViewport = Object.freeze({
    ...viewport,
    endLine: window.value.end,
  });
  const visualSelection = positions.value.selection;
  const visualSemantics = withRole(
    withValue(withDisabled(rest.semantics, disabled), content.value),
    "textbox",
    label,
  );
  const visualBindings =
    bindings ??
    documentEditorBindings(
      {
        undoCommandId,
        redoCommandId,
        scrollCommandId,
        saveCommandId,
        cancelCommandId,
      },
      disabled,
      interactionController !== undefined,
    );
  return NativeInput(
    cleanProps({
      ...rest,
      className: visualClassName,
      label,
      placeholder,
      value: content.value,
      multiline: true,
      cursor: positions.value.cursor,
      selectionStart: visualSelection?.start,
      selectionEnd: visualSelection?.end,
      selection:
        visualSelection === undefined
          ? undefined
          : { start: visualSelection.start, end: visualSelection.end },
      viewport: editorViewport,
      documentViewport,
      documentGeneration: snapshot.generation,
      documentRevision: snapshot.revision,
      documentLineStart: window.value.start,
      documentLineEnd: window.value.end,
      documentTotalLines: window.value.totalLines,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          overflow: "clip",
          width: editorWidth,
          height: editorHeight,
        }),
        { disabled, focusable: true },
      ),
      semantics: visualSemantics,
      bindings: disabled ? disableBindings(visualBindings) : visualBindings,
    }),
  );
};

/** Alias for callers that name the surface after its view role. */
export const DocumentEditorView = DocumentEditor;

interface DocumentEditorCommands {
  readonly undoCommandId: string;
  readonly redoCommandId: string;
  readonly scrollCommandId: string;
  readonly saveCommandId: string;
  readonly cancelCommandId: string;
}

interface VisualPositions {
  readonly cursor: number | undefined;
  readonly selection: Readonly<{ readonly start: number; readonly end: number }> | undefined;
}

function inputControllerFor(
  controller: DocumentEditorViewProps["controller"],
): DocumentEditorInputController | undefined {
  return controller instanceof DocumentEditorInputController ? controller : undefined;
}

function documentControllerFor(
  controller: DocumentEditorViewProps["controller"],
): DocumentEditorController {
  if (controller instanceof DocumentEditorInputController) return controller.editor;
  return controller;
}

function resolveCaret(
  explicit: DocumentEditorPosition | undefined,
  offset: number | undefined,
  window: DocumentLineWindow,
  content: string,
): DocumentEditorPosition | undefined {
  return explicit === undefined ? positionFromOffset(offset, window, content) : explicit;
}

function resolveSelection(
  explicit: DocumentEditorSelection | undefined,
  snapshot: { readonly selectionStart: number; readonly selectionEnd: number } | undefined,
  window: DocumentLineWindow,
  content: string,
): DocumentEditorSelection | undefined {
  return explicit === undefined ? selectionFromOffsets(snapshot, window, content) : explicit;
}

function positionFromOffset(
  offset: number | undefined,
  window: DocumentLineWindow,
  content: string,
): DocumentEditorPosition | undefined {
  if (offset === undefined) return undefined;
  const first = window.lines[0];
  const base = first?.range?.start ?? (window.start === 0 ? 0 : undefined);
  if (base === undefined) return undefined;
  const local = offset - base;
  if (!boundedInteger(local, 0, content.length)) return undefined;
  let cursor = 0;
  for (const [index, line] of window.lines.entries()) {
    const end = cursor + line.text.length;
    if (local <= end) return { line: window.start + index, column: local - cursor };
    cursor = end + 1;
  }
  return window.end === window.start + window.lines.length
    ? { line: window.end, column: 0 }
    : undefined;
}

function selectionFromOffsets(
  snapshot: { readonly selectionStart: number; readonly selectionEnd: number } | undefined,
  window: DocumentLineWindow,
  content: string,
): DocumentEditorSelection | undefined {
  if (snapshot === undefined) return undefined;
  const start = positionFromOffset(snapshot.selectionStart, window, content);
  const end = positionFromOffset(snapshot.selectionEnd, window, content);
  return start === undefined || end === undefined ? undefined : { start, end };
}

function readWindow(
  controller: DocumentEditorController,
  snapshot: DocumentEditorSnapshot,
  viewport: DocumentEditorViewport,
) {
  const available =
    snapshot.lineCount === undefined
      ? viewport.height
      : Math.max(0, Math.min(viewport.height, snapshot.lineCount - viewport.topLine));
  return controller.readLineWindow(viewport.topLine, available, {
    expectedGeneration: snapshot.generation,
    expectedRevision: snapshot.revision,
  });
}

function resolveViewport(input: DocumentEditorViewportInput | undefined): DocumentEditorViewport {
  return Object.freeze({
    topLine: input?.topLine ?? DEFAULT_DOCUMENT_EDITOR_VIEWPORT.topLine,
    leftColumn: input?.leftColumn ?? DEFAULT_DOCUMENT_EDITOR_VIEWPORT.leftColumn,
    width: input?.width ?? DEFAULT_DOCUMENT_EDITOR_VIEWPORT.width,
    height: input?.height ?? DEFAULT_DOCUMENT_EDITOR_VIEWPORT.height,
  });
}

function validateViewport(
  viewport: DocumentEditorViewport,
  controller: DocumentEditorController,
): DocumentError | undefined {
  const maxLines = Math.min(MAX_DOCUMENT_WINDOW_LINES, controller.source.maxWindowLines);
  const maxTopLine = controller.snapshot.lineCount ?? MAX_DOCUMENT_LENGTH;
  if (!boundedInteger(viewport.topLine, 0, maxTopLine)) {
    return localError("invalid viewport topLine", "use a non-negative bounded line index");
  }
  if (!boundedInteger(viewport.leftColumn, 0, MAX_DOCUMENT_EDITOR_VIEWPORT_DIMENSION)) {
    return localError("invalid viewport leftColumn", "use a non-negative bounded cell column");
  }
  if (!boundedInteger(viewport.width, 1, MAX_DOCUMENT_EDITOR_VIEWPORT_DIMENSION)) {
    return localError("invalid viewport width", "use a positive bounded cell width");
  }
  if (!boundedInteger(viewport.height, 1, maxLines)) {
    return localError(
      `invalid viewport height ${String(viewport.height)}`,
      `use 1..${String(maxLines)} visible lines`,
    );
  }
  const lineCount = controller.snapshot.lineCount;
  if (lineCount !== undefined && viewport.topLine > lineCount) {
    return localError(
      "invalid viewport topLine",
      `use a line index within 0..${String(lineCount)}`,
    );
  }
  return undefined;
}

function joinLines(
  lines: readonly DocumentLine[],
):
  | Readonly<{ readonly ok: true; readonly value: string }>
  | Readonly<{ readonly ok: false; readonly error: DocumentError }> {
  let output = "";
  for (const [index, line] of lines.entries()) {
    if (typeof line.text !== "string") {
      return { ok: false, error: localError("invalid document line", "return a string line") };
    }
    if (index > 0) output += "\n";
    output += line.text;
    if (output.length > MAX_DOCUMENT_WINDOW_LENGTH) {
      return {
        ok: false,
        error: localError(
          "document window exceeds the supported size",
          "request fewer lines or provide shorter source lines",
        ),
      };
    }
  }
  return { ok: true, value: output };
}

function resolvePositions(
  window: DocumentLineWindow,
  content: string,
  snapshot: DocumentEditorSnapshot,
  caret: DocumentEditorPosition | undefined,
  selection: DocumentEditorSelection | undefined,
):
  | Readonly<{ readonly ok: true; readonly value: VisualPositions }>
  | Readonly<{ readonly ok: false; readonly error: DocumentError }> {
  const lineLengths = window.lines.map((line) => line.text.length);
  const prefix = [0];
  for (const line of lineLengths) prefix.push((prefix.at(-1) ?? 0) + line + 1);
  const maxLine = snapshot.lineCount ?? MAX_DOCUMENT_WINDOW_LENGTH;
  const caretOffset =
    caret === undefined
      ? { ok: true as const, value: undefined }
      : positionOffset(caret, window, lineLengths, prefix, content.length, maxLine, false);
  if (!caretOffset.ok) return caretOffset;
  let visualSelection: VisualPositions["selection"];
  if (selection !== undefined) {
    const start = positionOffset(
      selection.start,
      window,
      lineLengths,
      prefix,
      content.length,
      maxLine,
      true,
    );
    if (!start.ok) return start;
    const end = positionOffset(
      selection.end,
      window,
      lineLengths,
      prefix,
      content.length,
      maxLine,
      true,
    );
    if (!end.ok) return end;
    visualSelection = Object.freeze({ start: start.value, end: end.value });
  }
  return {
    ok: true,
    value: Object.freeze({
      cursor:
        caretOffset.value === undefined || caretOffset.value < 0 ? undefined : caretOffset.value,
      selection: visualSelection,
    }),
  };
}

function positionOffset(
  position: DocumentEditorPosition,
  window: DocumentLineWindow,
  lineLengths: readonly number[],
  prefix: readonly number[],
  contentLength: number,
  maxLine: number,
  clampOutside: boolean,
):
  | Readonly<{ readonly ok: true; readonly value: number }>
  | Readonly<{ readonly ok: false; readonly error: DocumentError }> {
  if (
    !boundedInteger(position.line, 0, maxLine) ||
    !boundedInteger(position.column, 0, MAX_DOCUMENT_WINDOW_LENGTH)
  ) {
    return {
      ok: false,
      error: localError(
        "invalid document position",
        "use bounded non-negative line and column values",
      ),
    };
  }
  if (position.line < window.start) return { ok: true, value: clampOutside ? 0 : -1 };
  if (position.line > window.end) return { ok: true, value: clampOutside ? contentLength : -1 };
  if (position.line === window.end) {
    if (position.column !== 0) {
      return {
        ok: false,
        error: localError("invalid document position", "end-of-window positions use column 0"),
      };
    }
    return { ok: true, value: contentLength };
  }
  const index = position.line - window.start;
  const lineLength = lineLengths[index];
  const base = prefix[index];
  if (lineLength === undefined || base === undefined || position.column > lineLength) {
    return {
      ok: false,
      error: localError("invalid document position", "use a column within its line"),
    };
  }
  return { ok: true, value: base + position.column };
}

function documentEditorBindings(
  commands: DocumentEditorCommands,
  disabled: boolean,
  inputControllerAttached = false,
): readonly ReturnType<typeof createActionBinding>[] {
  const inputRoute = (commandId: string, title: string, keys: readonly string[]) =>
    createActionBinding({
      commandId,
      title,
      disabled,
      keyboardRoutes: keys.map((key) => ({ keys: [key] })),
      pointerRoutes: [],
    });
  return Object.freeze([
    createActionBinding({
      commandId: inputControllerAttached ? "input.focus" : "editor.focus",
      title: "focus document editor",
      disabled,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [
        { gesture: "activate", button: "primary" },
        { gesture: "drag", button: "primary" },
      ],
    }),
    inputRoute(
      commands.undoCommandId,
      "undo document edit",
      inputControllerAttached && commands.undoCommandId === "input.undo" ? [] : ["Control+Z"],
    ),
    inputRoute(
      commands.redoCommandId,
      "redo document edit",
      inputControllerAttached && commands.redoCommandId === "input.redo"
        ? []
        : ["Control+Y", "Control+Shift+Z"],
    ),
    inputRoute(commands.saveCommandId, "save document", ["Control+S"]),
    inputRoute(commands.cancelCommandId, "cancel document edit", ["Escape"]),
    createActionBinding({
      commandId: commands.scrollCommandId,
      title: "scroll document editor",
      disabled,
      keyboardRoutes: inputControllerAttached
        ? []
        : [
            { keys: ["ArrowUp"] },
            { keys: ["ArrowDown"] },
            { keys: ["PageUp"] },
            { keys: ["PageDown"] },
            { keys: ["Home"] },
            { keys: ["End"] },
          ],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
  ]);
}

type DocumentEditorRest = Pick<UICommonProps, "id" | "style" | "semantics">;

function errorSurface(
  rest: DocumentEditorRest,
  sourceClassName: string | undefined,
  label: string,
  error: DocumentError,
): UIElement {
  const message = `document-editor: ${error.code}; ${error.remedy}`;
  const className = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-error"] : undefined,
    sourceClassName,
  );
  return NativeView(
    cleanProps({
      ...rest,
      className,
      label,
      children: NativeView({
        children: message,
        style: { layout: { overflow: "clip" } },
        semantics: { role: "alert", name: `${label} error`, value: message },
      }),
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          overflow: "clip",
        }),
        { disabled: true, focusable: false },
      ),
      semantics: withRole(withDisabled(rest.semantics, true), "alert", label),
      bindings: undefined,
    }),
  );
}

function localError(received: string, remedy: string): DocumentError {
  return Object.freeze({
    code: "invalid-input" as const,
    operation: "ui.document-editor",
    expected: Object.freeze([remedy]),
    received: Object.freeze([received]),
    remedy,
    redacted: true as const,
  });
}

function boundedInteger(value: number, minimum: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function disableBindings(
  bindings: readonly ReturnType<typeof createActionBinding>[],
): readonly ReturnType<typeof createActionBinding>[] {
  return Object.freeze(bindings.map((binding) => Object.freeze({ ...binding, disabled: true })));
}

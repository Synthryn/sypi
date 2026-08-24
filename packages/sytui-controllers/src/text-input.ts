import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  MAX_TEXT_LENGTH,
} from "./shared.ts";
import { textInputDispatchResult } from "./text-input-dispatch.ts";
import {
  findWordBackward,
  findWordForward,
  lineIndexAt,
  moveVertically,
  TextInputNavigationCache,
} from "./text-input-navigation.ts";
import {
  isDelete,
  isMovement,
  isWellFormedUtf16,
  textCommand,
  type DeleteKind,
  type MovementKind,
  type TextCommand,
} from "./text-input-commands.ts";
import {
  sameComposition,
  snapshotComposition,
  TEXT_INPUT_CAPABILITIES,
  type TextInputCapabilities,
  type TextInputComposition,
} from "./text-input-composition.ts";
import {
  clampTextInputViewport,
  DEFAULT_TEXT_INPUT_VIEWPORT,
  MAX_TEXT_INPUT_VIEWPORT_DIMENSION,
  revealTextInputCaret,
  isValidTextInputViewportSize,
  sameTextInputCaret,
  sameTextInputViewport,
  textInputCaret,
  textInputViewport,
  type TextInputCaret,
  type TextInputViewport,
  type TextInputViewportSize,
} from "./text-input-viewport.ts";
import {
  TextInputHistory,
  textHistoryState,
  type ActiveTextInputComposition,
  type TextHistory,
} from "./text-input-history.ts";
import { TextInputMetricsCache } from "./text-input-metrics.ts";
import {
  ceilingGraphemeBoundary,
  cursorBoundary,
  floorGraphemeBoundary,
  nextBoundary,
  previousBoundary,
} from "./text-input-graphemes.ts";
import {
  applyTextInputComposition,
  type TextInputCompositionContext,
  type TextInputCompositionKind,
} from "./text-input-composition-operations.ts";

export interface TextInputSnapshot extends ControllerSnapshot {
  readonly kind: "text-input";
  readonly value: string;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectedText: string;
  readonly focused: boolean;
  readonly maxLength: number;
  readonly caret: TextInputCaret;
  readonly viewport: TextInputViewport;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly composition: TextInputComposition | null;
  readonly capabilities: TextInputCapabilities;
}

export interface TextInputControllerOptions {
  readonly value?: string;
  readonly maxLength?: number;
  readonly viewport?: TextInputViewportSize;
  readonly maxHistory?: number;
  readonly maxHistoryBytes?: number;
}

export type TextInputClipboardWriter = (text: string) => boolean | undefined;

type TextInputFocusCommand = Readonly<{
  readonly kind: "focus" | "blur";
  readonly commandId: string;
}>;
type TextInputCompositionCommand =
  | Readonly<{
      readonly kind: "composition-start" | "composition-end";
      readonly commandId: string;
      readonly text?: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{
      readonly kind: "composition-update";
      readonly commandId: string;
      readonly text: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{ readonly kind: "composition-cancel"; readonly commandId: string }>;

function isTextInputFocusCommand(command: TextCommand): command is TextInputFocusCommand {
  return command.kind === "focus" || command.kind === "blur";
}

function isTextInputCompositionCommand(
  command: TextCommand,
): command is TextInputCompositionCommand {
  return (
    command.kind === "composition-start" ||
    command.kind === "composition-update" ||
    command.kind === "composition-end" ||
    command.kind === "composition-cancel"
  );
}

export { MAX_TEXT_INPUT_HISTORY, MAX_TEXT_INPUT_HISTORY_BYTES } from "./text-input-history.ts";

export class TextInputController extends ControllerBase<TextInputSnapshot> {
  #metrics: TextInputMetricsCache;
  #navigation: TextInputNavigationCache;
  #anchor = 0;
  #preferredColumn: number | undefined;
  #history: TextInputHistory;
  #viewport: TextInputViewport;
  #composition: ActiveTextInputComposition | null = null;
  #historySnapshot = (): TextHistory =>
    textHistoryState(
      this.snapshot.value,
      this.snapshot.cursor,
      this.#anchor,
      this.snapshot.focused,
      this.#viewport,
    );

  constructor(options: TextInputControllerOptions = {}) {
    const maxLength = options.maxLength ?? MAX_TEXT_LENGTH;
    if (!isFiniteInteger(maxLength) || maxLength < 1 || maxLength > MAX_TEXT_LENGTH) {
      throw new ControllerInputError(`maxLength must be between 1 and ${MAX_TEXT_LENGTH}`);
    }
    const viewportSize = options.viewport ?? DEFAULT_TEXT_INPUT_VIEWPORT;
    if (!isValidTextInputViewportSize(viewportSize)) {
      throw new ControllerInputError(
        `viewport width and height must be between 1 and ${MAX_TEXT_INPUT_VIEWPORT_DIMENSION}`,
      );
    }
    const history = new TextInputHistory(options.maxHistory, options.maxHistoryBytes);
    const value = options.value ?? "";
    if (typeof value !== "string") throw new ControllerInputError("initial text must be a string");
    if (value.length > maxLength) throw new ControllerInputError("initial text exceeds maxLength");
    if (!isWellFormedUtf16(value)) {
      throw new ControllerInputError("initial text must be well-formed UTF-16 text");
    }
    const cursor = value.length;
    const metricsCache = new TextInputMetricsCache();
    const metrics = metricsCache.get(value);
    const navigation = new TextInputNavigationCache();
    const lines = navigation.lines(value);
    const caret = textInputCaret(value, metrics.boundaries, cursor, lines);
    const viewport = revealTextInputCaret(
      textInputViewport(viewportSize),
      caret,
      lines.length,
      value,
      metrics,
      lines,
    );
    super(
      Object.freeze({
        kind: "text-input" as const,
        revision: 0n,
        status: "active" as const,
        value,
        cursor,
        selectionStart: cursor,
        selectionEnd: cursor,
        selectedText: "",
        focused: false,
        maxLength,
        caret,
        viewport,
        canUndo: false,
        canRedo: false,
        composition: null,
        capabilities: TEXT_INPUT_CAPABILITIES,
      }),
    );
    this.#navigation = navigation;
    this.#viewport = viewport;
    this.#history = history;
    this.#metrics = metricsCache;
    this.#anchor = cursor;
  }

  setValue(value: string): ControllerResult<TextInputSnapshot> {
    const active = this.active("input.set-value");
    if (!active.ok) return active;
    if (this.#composition !== null) {
      return failure(
        invalidInput("input.set-value", "active composition", "end or cancel composition first"),
      );
    }
    if (value.length > this.snapshot.maxLength) {
      return failure(
        invalidInput("input.set-value", String(value.length), "text within maxLength"),
      );
    }
    if (!isWellFormedUtf16(value)) {
      return failure(
        invalidInput("input.set-value", "malformed UTF-16 text", "well-formed UTF-16 text"),
      );
    }
    if (value === this.snapshot.value) return success(this.snapshot);
    this.#history.pushUndo(this.#historySnapshot());
    this.#anchor = value.length;
    this.#preferredColumn = undefined;
    return this.commitState(
      this.textState(value, value.length, value.length, this.snapshot.focused),
    );
  }
  setSelection(start: number, end: number): ControllerResult<TextInputSnapshot> {
    const active = this.active("input.set-selection");
    if (!active.ok) return active;
    if (this.#composition !== null) {
      return failure(
        invalidInput(
          "input.set-selection",
          "active composition",
          "end or cancel composition first",
        ),
      );
    }
    const value = this.snapshot.value;
    const boundaries = this.#metrics.get(value).boundaries;
    if (
      !isFiniteInteger(start) ||
      !isFiniteInteger(end) ||
      cursorBoundary(boundaries, start) !== start ||
      cursorBoundary(boundaries, end) !== end
    ) {
      return failure(
        invalidInput(
          "input.set-selection",
          `${start},${end}`,
          "integer offsets at grapheme boundaries",
        ),
      );
    }
    this.#anchor = start;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(value, end, start, this.snapshot.focused, boundaries));
  }
  paste(text: string): ControllerResult<TextInputSnapshot> {
    const active = this.active("input.paste");
    if (!active.ok) return active;
    if (this.#composition !== null) {
      return failure(
        invalidInput("input.paste", "active composition", "end or cancel composition first"),
      );
    }
    return this.insert(text, "input.paste");
  }
  copy(): ControllerResult<string> {
    const active = this.active("input.copy");
    if (!active.ok) return active;
    if (this.#composition !== null) {
      return failure(
        invalidInput("input.copy", "active composition", "end or cancel composition first"),
      );
    }
    return success(this.snapshot.selectedText);
  }
  cut(writer: TextInputClipboardWriter): ControllerResult<TextInputSnapshot> {
    const active = this.active("input.cut");
    if (!active.ok) return active;
    if (this.#composition !== null) {
      return failure(
        invalidInput("input.cut", "active composition", "end or cancel composition first"),
      );
    }
    if (this.snapshot.selectionStart === this.snapshot.selectionEnd) {
      return success(this.snapshot);
    }
    let accepted: boolean;
    try {
      accepted = writer(this.snapshot.selectedText) === true;
    } catch {
      return failure(
        invalidInput("input.cut", "clipboard writer threw", "a non-throwing clipboard writer"),
      );
    }
    if (!accepted) {
      return success(this.snapshot);
    }
    return this.deleteRange(this.snapshot.selectionStart, this.snapshot.selectionEnd);
  }
  startComposition(
    text?: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-start",
      text,
      cursor,
      selectionStart,
      selectionEnd,
      "input.composition-start",
    );
  }
  updateComposition(
    text: string,
    cursor = text.length,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-update",
      text,
      cursor,
      selectionStart,
      selectionEnd,
      "input.composition-update",
    );
  }
  endComposition(
    text?: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-end",
      text,
      cursor,
      selectionStart,
      selectionEnd,
      "input.composition-end",
    );
  }
  cancelComposition(): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-cancel",
      undefined,
      undefined,
      undefined,
      undefined,
      "input.composition-cancel",
    );
  }
  resizeViewport(width: number, height: number): ControllerResult<TextInputSnapshot> {
    const active = this.active("input.resize-viewport");
    if (!active.ok) return active;
    const size = { width, height } satisfies TextInputViewportSize;
    if (!isValidTextInputViewportSize(size)) {
      return failure(
        invalidInput(
          "input.resize-viewport",
          `${width},${height}`,
          `positive dimensions no larger than ${MAX_TEXT_INPUT_VIEWPORT_DIMENSION}`,
        ),
      );
    }
    this.#viewport = revealTextInputCaret(
      Object.freeze({ ...this.#viewport, width, height }),
      this.snapshot.caret,
      this.#navigation.lines(this.snapshot.value).length,
      this.snapshot.value,
      this.#metrics.get(this.snapshot.value),
      this.#navigation.lines(this.snapshot.value),
    );
    return this.commitState(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        viewport: this.#viewport,
      }),
    );
  }

  scrollViewport(
    topLine: number,
    leftColumn = this.snapshot.viewport.leftColumn,
  ): ControllerResult<TextInputSnapshot> {
    const active = this.active("input.scroll-viewport");
    if (!active.ok) return active;
    if (
      !isFiniteInteger(topLine) ||
      topLine < 0 ||
      topLine > MAX_TEXT_INPUT_VIEWPORT_DIMENSION ||
      !isFiniteInteger(leftColumn) ||
      leftColumn < 0 ||
      leftColumn > MAX_TEXT_INPUT_VIEWPORT_DIMENSION
    ) {
      return failure(
        invalidInput(
          "input.scroll-viewport",
          `${topLine},${leftColumn}`,
          "non-negative integer viewport offsets",
        ),
      );
    }
    this.#viewport = clampTextInputViewport(
      this.#viewport,
      this.#navigation.lines(this.snapshot.value).length,
      topLine,
      leftColumn,
    );
    return this.commitState(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        viewport: this.#viewport,
      }),
    );
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const active = this.active("input.dispatch");
    if (!active.ok) return active;
    const command = textCommand(input);
    if (!command.ok) return command;
    const before = this.snapshot;

    if (isTextInputFocusCommand(command.value)) {
      return this.dispatchFocusCommand(command.value, before);
    }
    if (isTextInputCompositionCommand(command.value)) {
      return this.dispatchCompositionCommand(command.value, before);
    }
    if (this.#composition !== null) {
      return failure(
        invalidInput(
          "input.dispatch",
          command.value.kind,
          "composition update, end, or cancel while composing",
        ),
      );
    }
    if (command.value.kind === "insert" || command.value.kind === "paste") {
      const inserted =
        command.value.kind === "paste"
          ? this.paste(command.value.text)
          : this.insert(command.value.text, "input.insert");
      if (!inserted.ok) return inserted;
      return textInputDispatchResult(command.value.commandId, before, inserted.value);
    }
    if (command.value.kind === "undo" || command.value.kind === "redo") {
      const next = command.value.kind === "undo" ? this.undo() : this.redo();
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
    }
    if (command.value.kind === "select-all" || command.value.kind === "clear-selection") {
      const next = this.selection(command.value.kind);
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
    }
    if ("extend" in command.value && isMovement(command.value.kind)) {
      const next = this.move(command.value.kind, command.value.extend);
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
    }
    if (!isDelete(command.value.kind)) {
      return failure(invalidInput("input.command", command.value.kind, "an editing command"));
    }
    const next = this.delete(command.value.kind);
    if (!next.ok) return next;
    return textInputDispatchResult(command.value.commandId, before, next.value);
  }

  private dispatchFocusCommand(
    command: TextInputFocusCommand,
    before: TextInputSnapshot,
  ): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const focused = command.kind === "focus";
    const next =
      focused || this.#composition === null
        ? this.commitState(Object.freeze({ ...before, revision: this.nextRevision(), focused }))
        : this.composition(
            "composition-cancel",
            undefined,
            undefined,
            undefined,
            undefined,
            "input.blur",
            false,
          );
    if (!next.ok) return next;
    const blurred =
      focused || !next.value.focused
        ? next
        : this.commitState(
            Object.freeze({ ...next.value, revision: this.nextRevision(), focused: false }),
          );
    if (!blurred.ok) return blurred;
    return textInputDispatchResult(command.commandId, before, blurred.value);
  }

  private dispatchCompositionCommand(
    command: TextInputCompositionCommand,
    before: TextInputSnapshot,
  ): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const composition = command.kind === "composition-cancel" ? undefined : command;
    const next = this.composition(
      command.kind,
      composition?.text,
      composition?.compositionCursor,
      composition?.compositionSelectionStart,
      composition?.compositionSelectionEnd,
    );
    if (!next.ok) return next;
    return textInputDispatchResult(command.commandId, before, next.value);
  }

  private insert(text: string, operation = "input.insert"): ControllerResult<TextInputSnapshot> {
    if (text.length === 0) return success(this.snapshot);
    if (!isWellFormedUtf16(text)) {
      return failure(invalidInput(operation, "malformed UTF-16 text", "well-formed UTF-16 text"));
    }
    const { selectionStart, selectionEnd, value } = this.snapshot;
    const retainedLength = selectionStart + value.length - selectionEnd;
    if (text.length > this.snapshot.maxLength - retainedLength) {
      return failure(
        invalidInput(operation, String(retainedLength + text.length), "text within maxLength"),
      );
    }
    this.#history.pushUndo(this.#historySnapshot());
    const before = value.slice(0, selectionStart);
    const after = value.slice(selectionEnd);
    const nextValue = `${before}${text}${after}`;
    const metrics = this.#metrics.edit(
      this.snapshot.value,
      nextValue,
      selectionStart,
      selectionEnd,
      text,
    );
    const cursor = before.length + text.length;
    this.#anchor = cursor;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(nextValue, cursor, cursor, true, metrics.boundaries));
  }

  private move(kind: MovementKind, extend: boolean): ControllerResult<TextInputSnapshot> {
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    const hasSelection = selectionStart !== selectionEnd;
    if (!extend && hasSelection) {
      const collapseToStart =
        kind === "left" ||
        kind === "word-left" ||
        kind === "home" ||
        kind === "document-home" ||
        kind === "up";
      const target = collapseToStart ? selectionStart : selectionEnd;
      this.#anchor = target;
      this.#preferredColumn = undefined;
      return this.commitState(this.textState(value, target, target, true));
    }

    const boundaries = this.#metrics.get(value).boundaries;
    if (kind !== "up" && kind !== "down") this.#preferredColumn = undefined;
    let target = cursor;
    if (kind === "left") target = previousBoundary(boundaries, cursor);
    else if (kind === "right") target = nextBoundary(boundaries, cursor);
    else if (kind === "word-left")
      target = findWordBackward(value, cursor, this.#navigation.words(value));
    else if (kind === "word-right")
      target = findWordForward(value, cursor, this.#navigation.words(value));
    else if (kind === "home" || kind === "end") {
      const lines = this.#navigation.lines(value);
      const line = lines[lineIndexAt(lines, cursor)];
      if (line !== undefined) {
        target = kind === "home" ? line.start : floorGraphemeBoundary(boundaries, line.end);
      }
      this.#preferredColumn = undefined;
    } else if (kind === "document-home") {
      target = 0;
      this.#preferredColumn = undefined;
    } else if (kind === "document-end") {
      target = value.length;
      this.#preferredColumn = undefined;
    } else {
      const lines = this.#navigation.lines(value);
      const vertical = moveVertically(
        lines,
        boundaries,
        cursor,
        kind === "up" ? -1 : 1,
        this.#preferredColumn,
      );
      target = vertical.cursor;
      this.#preferredColumn = vertical.column;
    }

    const anchor = extend ? this.#anchor : target;
    if (!extend) this.#anchor = target;
    return this.commitState(this.textState(value, target, anchor, true, boundaries));
  }

  private delete(kind: DeleteKind): ControllerResult<TextInputSnapshot> {
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    let start = selectionStart;
    let end = selectionEnd;
    const boundaries = this.#metrics.get(value).boundaries;
    if (start === end) {
      if (kind === "delete-backward") start = previousBoundary(boundaries, cursor);
      else if (kind === "delete-forward") end = nextBoundary(boundaries, cursor);
      else if (kind === "delete-word-backward") {
        start = findWordBackward(value, cursor, this.#navigation.words(value));
      } else if (kind === "delete-word-forward") {
        end = findWordForward(value, cursor, this.#navigation.words(value));
      } else {
        const lines = this.#navigation.lines(value);
        const line = lines[lineIndexAt(lines, cursor)];
        if (line !== undefined) {
          if (kind === "delete-line-backward") start = line.start;
          else end = line.end;
        }
      }
    }
    start = floorGraphemeBoundary(boundaries, start);
    end =
      kind === "delete-line-forward"
        ? floorGraphemeBoundary(boundaries, end)
        : ceilingGraphemeBoundary(boundaries, end);
    if (start === end) return success(this.snapshot);
    return this.deleteRange(start, end);
  }

  private deleteRange(start: number, end: number): ControllerResult<TextInputSnapshot> {
    const { value } = this.snapshot;
    this.#history.pushUndo(this.#historySnapshot());
    const nextValue = `${value.slice(0, start)}${value.slice(end)}`;
    const nextMetrics = this.#metrics.edit(value, nextValue, start, end, "");
    this.#anchor = start;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(nextValue, start, start, true, nextMetrics.boundaries));
  }

  private selection(kind: "select-all" | "clear-selection"): ControllerResult<TextInputSnapshot> {
    const { value, cursor } = this.snapshot;
    const target = kind === "select-all" ? value.length : cursor;
    const anchor = kind === "select-all" ? 0 : target;
    this.#anchor = anchor;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(value, target, anchor, true));
  }

  private composition(
    kind: TextInputCompositionKind,
    text: string | undefined,
    compositionCursor: number | undefined,
    compositionSelectionStart: number | undefined,
    compositionSelectionEnd: number | undefined,
    operation = `input.${kind}`,
    focusOverride?: boolean,
  ): ControllerResult<TextInputSnapshot> {
    const active = this.active(operation);
    if (!active.ok) return active;
    return applyTextInputComposition(
      this.compositionContext(),
      kind,
      text,
      compositionCursor,
      compositionSelectionStart,
      compositionSelectionEnd,
      operation,
      focusOverride,
    );
  }

  private compositionContext(): TextInputCompositionContext {
    return {
      getSnapshot: () => this.snapshot,
      getComposition: () => this.#composition,
      getAnchor: () => this.#anchor,
      getViewport: () => this.#viewport,
      setComposition: (composition) => {
        this.#composition = composition;
      },
      setAnchor: (anchor) => {
        this.#anchor = anchor;
      },
      setViewport: (viewport) => {
        this.#viewport = viewport;
      },
      setPreferredColumn: (column) => {
        this.#preferredColumn = column;
      },
      metrics: this.#metrics,
      history: this.#history,
      historySnapshot: this.#historySnapshot,
      nextRevision: () => this.nextRevision(),
      commitState: (next) => this.commitState(next),
      textState: (value, cursor, anchor, focused, boundaries, composition, revealCaret) =>
        this.textState(value, cursor, anchor, focused, boundaries, composition, revealCaret),
    };
  }

  private undo(): ControllerResult<TextInputSnapshot> {
    return this.#history.undo(this.#historySnapshot(), this.snapshot, (state) =>
      this.restoreHistory(state),
    );
  }

  private redo(): ControllerResult<TextInputSnapshot> {
    return this.#history.redo(this.#historySnapshot(), this.snapshot, (state) =>
      this.restoreHistory(state),
    );
  }

  private restoreHistory(state: TextHistory): ControllerResult<TextInputSnapshot> {
    this.#preferredColumn = undefined;
    this.#viewport = state.viewport;
    const boundaries = this.#metrics.get(state.value).boundaries;
    return this.commitState(
      this.textState(
        state.value,
        state.cursor,
        state.anchor,
        state.focused,
        boundaries,
        null,
        false,
      ),
    );
  }

  private textState(
    value: string,
    cursor: number,
    anchor: number,
    focused: boolean,
    boundaries = this.#metrics.get(value).boundaries,
    composition: TextInputComposition | null = snapshotComposition(this.#composition),
    revealCaret = true,
  ): TextInputSnapshot {
    const normalizedCursor = cursorBoundary(boundaries, cursor);
    const normalizedAnchor = cursorBoundary(boundaries, anchor);
    const selectionStart = Math.min(normalizedAnchor, normalizedCursor);
    const selectionEnd = Math.max(normalizedAnchor, normalizedCursor);
    const lines = this.#navigation.lines(value);
    const caret = textInputCaret(value, boundaries, normalizedCursor, lines);
    const metrics = this.#metrics.get(value);
    if (revealCaret) {
      this.#viewport = revealTextInputCaret(
        this.#viewport,
        caret,
        lines.length,
        value,
        metrics,
        lines,
      );
    }
    this.#anchor = normalizedAnchor;
    this.#metrics.set(value, { boundaries, widths: metrics.widths });
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      value,
      cursor: normalizedCursor,
      selectionStart,
      selectionEnd,
      selectedText: value.slice(selectionStart, selectionEnd),
      focused,
      caret,
      viewport: this.#viewport,
      canUndo: this.#history.canUndo,
      canRedo: this.#history.canRedo,
      composition,
      capabilities: TEXT_INPUT_CAPABILITIES,
    });
  }

  private commitState(next: TextInputSnapshot): ControllerResult<TextInputSnapshot> {
    if (
      this.snapshot.value === next.value &&
      this.snapshot.cursor === next.cursor &&
      this.snapshot.selectionStart === next.selectionStart &&
      this.snapshot.selectionEnd === next.selectionEnd &&
      this.snapshot.focused === next.focused &&
      sameTextInputCaret(this.snapshot.caret, next.caret) &&
      sameTextInputViewport(this.snapshot.viewport, next.viewport) &&
      this.snapshot.canUndo === next.canUndo &&
      this.snapshot.canRedo === next.canRedo &&
      sameComposition(this.snapshot.composition, next.composition)
    ) {
      return success(this.snapshot);
    }
    return this.commit(next);
  }
}

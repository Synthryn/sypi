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
} from "./text-input-commands.ts";
import {
  sameComposition,
  snapshotComposition,
  TEXT_INPUT_CAPABILITIES,
  validateCompositionCursor,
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

export { MAX_TEXT_INPUT_HISTORY, MAX_TEXT_INPUT_HISTORY_BYTES } from "./text-input-history.ts";

export class TextInputController extends ControllerBase<TextInputSnapshot> {
  #metrics: TextInputMetricsCache;
  #navigation: TextInputNavigationCache;
  #anchor = 0;
  #preferredColumn: number | undefined;
  #history: TextInputHistory;
  #viewport: TextInputViewport;
  #composition: ActiveTextInputComposition | null = null;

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
    this.#history.pushUndo(this.historyState());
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
    const boundaries = this.boundariesFor(value);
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
  startComposition(text?: string, cursor?: number): ControllerResult<TextInputSnapshot> {
    return this.compositionCommand("input.composition-start", "composition-start", text, cursor);
  }
  updateComposition(text: string, cursor = text.length): ControllerResult<TextInputSnapshot> {
    return this.compositionCommand("input.composition-update", "composition-update", text, cursor);
  }
  endComposition(text?: string, cursor?: number): ControllerResult<TextInputSnapshot> {
    return this.compositionCommand("input.composition-end", "composition-end", text, cursor);
  }
  cancelComposition(): ControllerResult<TextInputSnapshot> {
    return this.compositionCommand("input.composition-cancel", "composition-cancel");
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

    if (command.value.kind === "focus" || command.value.kind === "blur") {
      const focused = command.value.kind === "focus";
      const next = this.commitState(
        Object.freeze({ ...before, revision: this.nextRevision(), focused }),
      );
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
    }
    if (
      command.value.kind === "composition-start" ||
      command.value.kind === "composition-update" ||
      command.value.kind === "composition-end" ||
      command.value.kind === "composition-cancel"
    ) {
      const next = this.composition(
        command.value.kind,
        "text" in command.value ? command.value.text : undefined,
        "compositionCursor" in command.value ? command.value.compositionCursor : undefined,
      );
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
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

  private compositionCommand(
    operation: string,
    kind: "composition-start" | "composition-update" | "composition-end" | "composition-cancel",
    text?: string,
    cursor?: number,
  ): ControllerResult<TextInputSnapshot> {
    const active = this.active(operation);
    return active.ok ? this.composition(kind, text, cursor) : active;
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
    this.#history.pushUndo(this.historyState());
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

    const boundaries = this.boundariesFor(value);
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
    const boundaries = this.boundariesFor(value);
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
    this.#history.pushUndo(this.historyState());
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
    kind: "composition-start" | "composition-update" | "composition-end" | "composition-cancel",
    text: string | undefined,
    compositionCursor: number | undefined,
    operation = `input.${kind}`,
  ): ControllerResult<TextInputSnapshot> {
    if (kind === "composition-start") {
      if (this.#composition !== null) {
        return failure(invalidInput(operation, "active composition", "no active composition"));
      }
      const { selectionStart, selectionEnd, value, cursor } = this.snapshot;
      const initialText = text ?? "";
      const initialCursor =
        compositionCursor === undefined ? initialText.length : compositionCursor;
      const validInitialCursor = validateCompositionCursor(initialText, initialCursor, operation);
      if (!validInitialCursor.ok) return validInitialCursor;
      this.#composition = {
        baseValue: value,
        baseCursor: cursor,
        baseAnchor: this.#anchor,
        baseFocused: this.snapshot.focused,
        baseViewport: this.#viewport,
        start: selectionStart,
        end: selectionEnd,
        text: "",
        cursor,
      };
      if (initialText.length === 0) {
        return this.commitState(this.textState(value, cursor, this.#anchor, true, undefined));
      }
      const updated = this.compositionUpdate(initialText, initialCursor, operation);
      if (!updated.ok) this.#composition = null;
      return updated;
    }

    if (kind === "composition-update") {
      if (text === undefined) {
        return failure(invalidInput(operation, "missing text", "bounded text"));
      }
      return this.compositionUpdate(text, compositionCursor, operation);
    }

    const active = this.#composition;
    if (active === null) {
      if (kind === "composition-end" && text !== undefined) {
        const cursor = compositionCursor ?? text.length;
        const valid = validateCompositionCursor(text, cursor, "input.composition-end");
        if (!valid.ok) return valid;
        return this.commitStandaloneComposition(text, valid.value, operation);
      }
      return failure(invalidInput(operation, "no active composition", "an active composition"));
    }
    if (kind === "composition-end" && text !== undefined) {
      const updated = this.compositionUpdate(text, compositionCursor, "input.composition-end");
      if (!updated.ok) return updated;
    }
    if (kind === "composition-cancel") {
      this.#composition = null;
      this.#anchor = active.baseAnchor;
      this.#preferredColumn = undefined;
      this.#viewport = active.baseViewport;
      const boundaries = this.boundariesFor(active.baseValue);
      return this.commitState(
        this.textState(
          active.baseValue,
          active.baseCursor,
          active.baseAnchor,
          active.baseFocused,
          boundaries,
          null,
          false,
        ),
      );
    }

    if (active.baseValue !== this.snapshot.value) {
      this.#history.pushUndo(
        textHistoryState(
          active.baseValue,
          active.baseCursor,
          active.baseAnchor,
          active.baseFocused,
          active.baseViewport,
        ),
      );
    }
    this.#composition = null;
    return this.commitState(
      this.textState(
        this.snapshot.value,
        this.snapshot.cursor,
        this.#anchor,
        this.snapshot.focused,
        this.boundariesFor(this.snapshot.value),
        null,
      ),
    );
  }

  /**
   * Apply a native final payload as one edit. Native hosts can deliver a
   * commit without the optional preedit start/update sequence; publishing a
   * synthetic preview here would expose a transient composition to renderers
   * and subscribers even though the host already marked the text final.
   */
  private commitStandaloneComposition(
    text: string,
    cursor: number,
    operation: string,
  ): ControllerResult<TextInputSnapshot> {
    const { selectionStart, selectionEnd, value, cursor: baseCursor } = this.snapshot;
    const retainedLength = selectionStart + value.length - selectionEnd;
    if (text.length > this.snapshot.maxLength - retainedLength) {
      return failure(
        invalidInput(operation, String(retainedLength + text.length), "text within maxLength"),
      );
    }
    if (text.length === 0) {
      this.#preferredColumn = undefined;
      return this.commitState(
        this.textState(value, baseCursor, this.#anchor, true, this.boundariesFor(value), null),
      );
    }

    const nextValue = `${value.slice(0, selectionStart)}${text}${value.slice(selectionEnd)}`;
    if (nextValue !== value) this.#history.pushUndo(this.historyState());
    const metrics = this.#metrics.edit(value, nextValue, selectionStart, selectionEnd, text);
    const requestedCursor = selectionStart + cursor;
    const nextCursor = cursorBoundary(metrics.boundaries, requestedCursor);
    this.#anchor = nextCursor;
    this.#preferredColumn = undefined;
    return this.commitState(
      this.textState(nextValue, nextCursor, nextCursor, true, metrics.boundaries, null),
    );
  }

  private compositionUpdate(
    text: string,
    cursor = text.length,
    operation = "input.composition-update",
  ): ControllerResult<TextInputSnapshot> {
    const validCursor = validateCompositionCursor(text, cursor, operation);
    if (!validCursor.ok) return validCursor;
    const active = this.#composition;
    if (active === null) {
      return failure(invalidInput(operation, "no active composition", "an active composition"));
    }
    const value = this.snapshot.value;
    const retainedLength = active.start + value.length - active.end;
    if (text.length > this.snapshot.maxLength - retainedLength) {
      return failure(
        invalidInput(operation, String(retainedLength + text.length), "text within maxLength"),
      );
    }
    const nextValue = `${value.slice(0, active.start)}${text}${value.slice(active.end)}`;
    const nextEnd = active.start + text.length;
    const requestedCursor = active.start + cursor;
    const metrics = this.#metrics.edit(value, nextValue, active.start, active.end, text);
    const nextCursor = cursorBoundary(metrics.boundaries, requestedCursor);
    this.#composition = Object.freeze({ ...active, end: nextEnd, text, cursor: nextCursor });
    this.#anchor = nextCursor;
    this.#preferredColumn = undefined;
    return this.commitState(
      this.textState(
        nextValue,
        nextCursor,
        nextCursor,
        true,
        metrics.boundaries,
        snapshotComposition(this.#composition),
      ),
    );
  }

  private undo(): ControllerResult<TextInputSnapshot> {
    return this.#history.undo(this.historyState(), this.snapshot, (state) =>
      this.restoreHistory(state),
    );
  }

  private redo(): ControllerResult<TextInputSnapshot> {
    return this.#history.redo(this.historyState(), this.snapshot, (state) =>
      this.restoreHistory(state),
    );
  }

  private restoreHistory(state: TextHistory): ControllerResult<TextInputSnapshot> {
    this.#preferredColumn = undefined;
    this.#viewport = state.viewport;
    const boundaries = this.boundariesFor(state.value);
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

  private historyState(): TextHistory {
    return textHistoryState(
      this.snapshot.value,
      this.snapshot.cursor,
      this.#anchor,
      this.snapshot.focused,
      this.#viewport,
    );
  }

  private textState(
    value: string,
    cursor: number,
    anchor: number,
    focused: boolean,
    boundaries = this.boundariesFor(value),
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
    const current = this.snapshot;
    if (
      current.value === next.value &&
      current.cursor === next.cursor &&
      current.selectionStart === next.selectionStart &&
      current.selectionEnd === next.selectionEnd &&
      current.focused === next.focused &&
      sameTextInputCaret(current.caret, next.caret) &&
      sameTextInputViewport(current.viewport, next.viewport) &&
      current.canUndo === next.canUndo &&
      current.canRedo === next.canRedo &&
      sameComposition(current.composition, next.composition)
    ) {
      return success(current);
    }
    return this.commit(next);
  }

  private boundariesFor(value: string): readonly number[] {
    return this.#metrics.get(value).boundaries;
  }
}

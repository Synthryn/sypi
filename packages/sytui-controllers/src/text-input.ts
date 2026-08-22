import { segmentUnicode } from "@sytui/core";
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
import {
  findWordBackward,
  findWordForward,
  lineIndexAt,
  lineRanges,
  moveVertically,
} from "./text-input-navigation.ts";
import {
  isDelete,
  isMovement,
  isWellFormedUtf16,
  textCommand,
  type DeleteKind,
  type MovementKind,
} from "./text-input-commands.ts";

export interface TextInputSnapshot extends ControllerSnapshot {
  readonly kind: "text-input";
  readonly value: string;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly focused: boolean;
  readonly maxLength: number;
}

export interface TextInputControllerOptions {
  readonly value?: string;
  readonly maxLength?: number;
}

interface TextHistory {
  readonly value: string;
  readonly cursor: number;
  readonly anchor: number;
}

const MAX_UNDO_ENTRIES = 512;

export class TextInputController extends ControllerBase<TextInputSnapshot> {
  #boundaries: readonly number[] | undefined;
  #boundariesValue: string | undefined;
  #independentAscii = false;
  #anchor = 0;
  #preferredColumn: number | undefined;
  #undoStack: TextHistory[] = [];
  #redoStack: TextHistory[] = [];

  constructor(options: TextInputControllerOptions = {}) {
    const maxLength = options.maxLength ?? MAX_TEXT_LENGTH;
    if (!isFiniteInteger(maxLength) || maxLength < 1 || maxLength > MAX_TEXT_LENGTH) {
      throw new ControllerInputError(`maxLength must be between 1 and ${MAX_TEXT_LENGTH}`);
    }
    const value = options.value ?? "";
    if (value.length > maxLength) throw new ControllerInputError("initial text exceeds maxLength");
    const cursor = value.length;
    const boundaries = graphemeBoundaries(value);
    const independentAscii = isIndependentAscii(value);
    super(
      Object.freeze({
        kind: "text-input" as const,
        revision: 0n,
        status: "active" as const,
        value,
        cursor,
        selectionStart: cursor,
        selectionEnd: cursor,
        focused: false,
        maxLength,
      }),
    );
    this.#boundariesValue = value;
    this.#boundaries = boundaries;
    this.#independentAscii = independentAscii;
    this.#anchor = cursor;
  }

  setValue(value: string): ControllerResult<TextInputSnapshot> {
    const active = this.active("input.set-value");
    if (!active.ok) return active;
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
    this.pushUndo();
    const boundaries = graphemeBoundaries(value);
    this.#boundariesValue = value;
    this.#boundaries = boundaries;
    this.#independentAscii = isIndependentAscii(value);
    this.#anchor = value.length;
    this.#preferredColumn = undefined;
    return this.commitState(
      this.textState(value, value.length, value.length, this.snapshot.focused),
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
      return this.dispatchResult(command.value.commandId, before, next.value);
    }
    if (command.value.kind === "insert") {
      const inserted = this.insert(command.value.text);
      if (!inserted.ok) return inserted;
      return this.dispatchResult(command.value.commandId, before, inserted.value);
    }
    if (command.value.kind === "undo" || command.value.kind === "redo") {
      const next = command.value.kind === "undo" ? this.undo() : this.redo();
      if (!next.ok) return next;
      return this.dispatchResult(command.value.commandId, before, next.value);
    }
    if (command.value.kind === "select-all" || command.value.kind === "clear-selection") {
      const next = this.selection(command.value.kind);
      if (!next.ok) return next;
      return this.dispatchResult(command.value.commandId, before, next.value);
    }
    if ("extend" in command.value && isMovement(command.value.kind)) {
      const next = this.move(command.value.kind, command.value.extend);
      if (!next.ok) return next;
      return this.dispatchResult(command.value.commandId, before, next.value);
    }
    if (!isDelete(command.value.kind)) {
      return failure(invalidInput("input.command", command.value.kind, "an editing command"));
    }
    const next = this.delete(command.value.kind);
    if (!next.ok) return next;
    return this.dispatchResult(command.value.commandId, before, next.value);
  }

  private dispatchResult(
    commandId: string,
    before: TextInputSnapshot,
    snapshot: TextInputSnapshot,
  ): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    return success(
      Object.freeze({
        commandId,
        changed: snapshot !== before,
        activated: false,
        snapshot,
      }),
    );
  }

  private insert(text: string): ControllerResult<TextInputSnapshot> {
    if (text.length === 0) return success(this.snapshot);
    if (!isWellFormedUtf16(text)) {
      return failure(
        invalidInput("input.insert", "malformed UTF-16 text", "well-formed UTF-16 text"),
      );
    }
    const { selectionStart, selectionEnd, value } = this.snapshot;
    const retainedLength = selectionStart + value.length - selectionEnd;
    if (text.length > this.snapshot.maxLength - retainedLength) {
      return failure(
        invalidInput("input.insert", String(retainedLength + text.length), "text within maxLength"),
      );
    }
    this.pushUndo();
    const before = value.slice(0, selectionStart);
    const after = value.slice(selectionEnd);
    const nextValue = `${before}${text}${after}`;
    const boundaries = this.boundariesForEdit(
      this.snapshot.value,
      nextValue,
      selectionStart,
      selectionEnd,
      text,
    );
    const cursor = before.length + text.length;
    this.#anchor = cursor;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(nextValue, cursor, cursor, true, boundaries));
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
    else if (kind === "word-left") target = findWordBackward(value, cursor);
    else if (kind === "word-right") target = findWordForward(value, cursor);
    else if (kind === "home" || kind === "end") {
      const lines = lineRanges(value);
      const line = lines[lineIndexAt(lines, cursor)];
      if (line !== undefined) target = kind === "home" ? line.start : line.end;
      this.#preferredColumn = undefined;
    } else if (kind === "document-home") {
      target = 0;
      this.#preferredColumn = undefined;
    } else if (kind === "document-end") {
      target = value.length;
      this.#preferredColumn = undefined;
    } else {
      const lines = lineRanges(value);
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
      else if (kind === "delete-word-backward") start = findWordBackward(value, cursor);
      else if (kind === "delete-word-forward") end = findWordForward(value, cursor);
      else {
        const lines = lineRanges(value);
        const line = lines[lineIndexAt(lines, cursor)];
        if (line !== undefined) {
          if (kind === "delete-line-backward") start = line.start;
          else end = line.end;
        }
      }
    }
    if (start === end) return success(this.snapshot);
    this.pushUndo();
    const nextValue = `${value.slice(0, start)}${value.slice(end)}`;
    const nextBoundaries = this.boundariesForEdit(value, nextValue, start, end, "");
    this.#anchor = start;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(nextValue, start, start, true, nextBoundaries));
  }

  private selection(kind: "select-all" | "clear-selection"): ControllerResult<TextInputSnapshot> {
    const { value, cursor } = this.snapshot;
    const target = kind === "select-all" ? value.length : cursor;
    const anchor = kind === "select-all" ? 0 : target;
    this.#anchor = anchor;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(value, target, anchor, true));
  }

  private undo(): ControllerResult<TextInputSnapshot> {
    const previous = this.#undoStack.pop();
    if (previous === undefined) return success(this.snapshot);
    this.#redoStack.push(this.historyState());
    this.#anchor = previous.anchor;
    this.#preferredColumn = undefined;
    const boundaries = this.boundariesFor(previous.value);
    return this.commitState(
      this.textState(previous.value, previous.cursor, previous.anchor, true, boundaries),
    );
  }

  private redo(): ControllerResult<TextInputSnapshot> {
    const next = this.#redoStack.pop();
    if (next === undefined) return success(this.snapshot);
    this.#undoStack.push(this.historyState());
    this.#anchor = next.anchor;
    this.#preferredColumn = undefined;
    const boundaries = this.boundariesFor(next.value);
    return this.commitState(this.textState(next.value, next.cursor, next.anchor, true, boundaries));
  }

  private pushUndo(): void {
    this.#undoStack.push(this.historyState());
    if (this.#undoStack.length > MAX_UNDO_ENTRIES) this.#undoStack.shift();
    this.#redoStack = [];
  }

  private historyState(): TextHistory {
    return {
      value: this.snapshot.value,
      cursor: this.snapshot.cursor,
      anchor: this.#anchor,
    };
  }

  private textState(
    value: string,
    cursor: number,
    anchor: number,
    focused: boolean,
    boundaries = this.boundariesFor(value),
  ): TextInputSnapshot {
    const normalizedCursor = cursorBoundary(boundaries, cursor);
    const normalizedAnchor = cursorBoundary(boundaries, anchor);
    const selectionStart = Math.min(normalizedAnchor, normalizedCursor);
    const selectionEnd = Math.max(normalizedAnchor, normalizedCursor);
    this.#anchor = normalizedAnchor;
    this.#boundariesValue = value;
    this.#boundaries = boundaries;
    this.#independentAscii = isIndependentAscii(value);
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      value,
      cursor: normalizedCursor,
      selectionStart,
      selectionEnd,
      focused,
    });
  }

  private commitState(next: TextInputSnapshot): ControllerResult<TextInputSnapshot> {
    const current = this.snapshot;
    if (
      current.value === next.value &&
      current.cursor === next.cursor &&
      current.selectionStart === next.selectionStart &&
      current.selectionEnd === next.selectionEnd &&
      current.focused === next.focused
    ) {
      return success(current);
    }
    return this.commit(next);
  }

  private boundariesFor(value: string): readonly number[] {
    if (this.#boundaries !== undefined && this.#boundariesValue === value) {
      return this.#boundaries;
    }
    const boundaries = graphemeBoundaries(value);
    this.#boundariesValue = value;
    this.#boundaries = boundaries;
    this.#independentAscii = isIndependentAscii(value);
    return boundaries;
  }

  private boundariesForEdit(
    previousValue: string,
    nextValue: string,
    start: number,
    end: number,
    inserted: string,
  ): readonly number[] {
    const previousBoundaries = this.boundariesFor(previousValue);
    if (this.#independentAscii && isIndependentAscii(inserted)) {
      return spliceIndependentBoundaries(previousBoundaries, start, end, inserted.length);
    }
    return incrementalGraphemeBoundaries(
      previousBoundaries,
      nextValue,
      start,
      end,
      inserted.length,
    );
  }
}

function isIndependentAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0x20 || codeUnit > 0x7e) return false;
  }
  return true;
}

function spliceIndependentBoundaries(
  boundaries: readonly number[],
  start: number,
  end: number,
  insertedLength: number,
): readonly number[] {
  const removedLength = end - start;
  const nextLength = boundaries.length - removedLength + insertedLength;
  const next: number[] = [];
  next.length = nextLength;
  let index = 0;
  while (index <= start) {
    next[index] = index;
    index += 1;
  }
  while (index <= start + insertedLength) {
    next[index] = index;
    index += 1;
  }
  const delta = insertedLength - removedLength;
  for (let oldIndex = end + 1; oldIndex < boundaries.length; oldIndex += 1) {
    next[oldIndex + delta] = boundaries[oldIndex] + delta;
  }
  return Object.freeze(next);
}

function incrementalGraphemeBoundaries(
  previous: readonly number[],
  nextValue: string,
  start: number,
  end: number,
  insertedLength: number,
): readonly number[] {
  const clusterCount = previous.length - 1;
  const startIndex = lowerBound(previous, start);
  const endIndex = lowerBound(previous, end);
  let leftIndex = Math.max(0, startIndex - 1);
  let rightIndex = Math.min(clusterCount, endIndex + 1);
  const delta = insertedLength - (end - start);

  while (true) {
    const left = previous[leftIndex] ?? 0;
    const oldRight = previous[rightIndex] ?? previous[previous.length - 1] ?? 0;
    const right = oldRight + delta;
    const local = graphemeBoundaries(nextValue.slice(left, right));
    const leftStable = leftIndex === 0 || local[1] === (previous[leftIndex + 1] ?? left) - left;
    const lastLocalIndex = local.length - 2;
    const rightStable =
      rightIndex === clusterCount ||
      local[lastLocalIndex] === right - (oldRight - (previous[rightIndex - 1] ?? oldRight)) - left;
    if ((leftStable && rightStable) || (leftIndex === 0 && rightIndex === clusterCount)) {
      return spliceLocalBoundaries(previous, local, leftIndex, rightIndex, delta);
    }
    if (!leftStable && leftIndex > 0) leftIndex -= 1;
    if (!rightStable && rightIndex < clusterCount) rightIndex += 1;
  }
}

function spliceLocalBoundaries(
  previous: readonly number[],
  local: readonly number[],
  leftIndex: number,
  rightIndex: number,
  delta: number,
): readonly number[] {
  const left = previous[leftIndex] ?? 0;
  const next: number[] = previous.slice(0, leftIndex + 1);
  for (let index = 1; index < local.length; index += 1) {
    const boundary = local[index];
    if (boundary !== undefined) next.push(left + boundary);
  }
  for (let index = rightIndex + 1; index < previous.length; index += 1) {
    const boundary = previous[index];
    if (boundary !== undefined) next.push(boundary + delta);
  }
  return Object.freeze(next);
}

function graphemeBoundaries(value: string): readonly number[] {
  if (isIndependentAscii(value)) return asciiBoundaries(value.length);
  const segmentation = segmentUnicode({ text: value });
  if (!segmentation.ok) {
    throw new ControllerInputError("text could not be segmented into grapheme boundaries");
  }
  const boundaries = [0];
  for (const cluster of segmentation.value.clusters) {
    const previous = boundaries[boundaries.length - 1];
    if (previous !== undefined && cluster.sourceEnd > previous) boundaries.push(cluster.sourceEnd);
  }
  if (boundaries[boundaries.length - 1] !== value.length) boundaries.push(value.length);
  return Object.freeze(boundaries);
}

function asciiBoundaries(length: number): readonly number[] {
  const boundaries: number[] = [];
  for (let index = 0; index <= length; index += 1) boundaries.push(index);
  return Object.freeze(boundaries);
}

function previousBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[lowerBound(boundaries, cursor) - 1] ?? 0;
}

function nextBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[upperBound(boundaries, cursor)] ?? boundaries[boundaries.length - 1] ?? cursor;
}

function cursorBoundary(boundaries: readonly number[], cursor: number): number {
  const index = lowerBound(boundaries, cursor);
  return boundaries[index] === cursor
    ? cursor
    : (boundaries[index] ?? boundaries[boundaries.length - 1] ?? cursor);
}

function lowerBound(boundaries: readonly number[], value: number): number {
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const boundary = boundaries[middle];
    if (boundary === undefined || boundary >= value) end = middle;
    else start = middle + 1;
  }
  return start;
}

function upperBound(boundaries: readonly number[], value: number): number {
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const boundary = boundaries[middle];
    if (boundary === undefined || boundary > value) end = middle;
    else start = middle + 1;
  }
  return start;
}

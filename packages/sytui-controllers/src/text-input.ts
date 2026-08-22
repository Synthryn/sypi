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
import { segmentUnicode } from "@sytui/core";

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

export class TextInputController extends ControllerBase<TextInputSnapshot> {
  #boundaries: readonly number[] | undefined;
  #boundariesValue: string | undefined;
  #independentAscii = false;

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
  }

  setValue(value: string): ControllerResult<TextInputSnapshot> {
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
    const boundaries = graphemeBoundaries(value);
    this.#independentAscii = isIndependentAscii(value);
    return this.commit(this.nextTextState(value, value.length, false, boundaries));
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const active = this.active("input.dispatch");
    if (!active.ok) return active;
    const command = textCommand(input);
    if (!command.ok) return command;
    if (command.value.kind === "focus") {
      const focused = this.commit(
        Object.freeze({ ...this.snapshot, revision: this.nextRevision(), focused: true }),
      );
      if (!focused.ok) return focused;
      return success(
        Object.freeze({
          commandId: "input.focus",
          changed: true,
          activated: false,
          snapshot: focused.value,
        }),
      );
    }
    if (command.value.kind === "blur") {
      const blurred = this.commit(
        Object.freeze({ ...this.snapshot, revision: this.nextRevision(), focused: false }),
      );
      if (!blurred.ok) return blurred;
      return success(
        Object.freeze({
          commandId: "input.blur",
          changed: true,
          activated: false,
          snapshot: blurred.value,
        }),
      );
    }
    if (command.value.kind === "insert") {
      const inserted = this.insert(command.value.text);
      if (!inserted.ok) return inserted;
      return success(
        Object.freeze({
          commandId: "input.insert",
          changed: true,
          activated: false,
          snapshot: inserted.value,
        }),
      );
    }
    const next = this.edit(command.value.kind);
    if (!next.ok) return next;
    return success(
      Object.freeze({
        commandId: `input.${command.value.kind}`,
        changed: true,
        activated: false,
        snapshot: next.value,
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
    return this.commit(
      this.nextTextState(nextValue, before.length + text.length, true, boundaries),
    );
  }

  private edit(
    kind: "delete-backward" | "delete-forward" | "left" | "right" | "home" | "end",
  ): ControllerResult<TextInputSnapshot> {
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    const boundaries = this.boundariesFor(value);
    if (kind === "left") {
      return this.commit(
        this.nextTextState(value, previousBoundary(boundaries, cursor), true, boundaries),
      );
    }
    if (kind === "right") {
      return this.commit(
        this.nextTextState(value, nextBoundary(boundaries, cursor), true, boundaries),
      );
    }
    if (kind === "home") return this.commit(this.nextTextState(value, 0, true));
    if (kind === "end") return this.commit(this.nextTextState(value, value.length, true));
    if (selectionStart !== selectionEnd) {
      const nextValue = `${value.slice(0, selectionStart)}${value.slice(selectionEnd)}`;
      const nextBoundaries = this.boundariesForEdit(
        value,
        nextValue,
        selectionStart,
        selectionEnd,
        "",
      );
      return this.commit(this.nextTextState(nextValue, selectionStart, true, nextBoundaries));
    }
    if (kind === "delete-backward" && cursor > 0) {
      const start = previousBoundary(boundaries, cursor);
      const nextValue = `${value.slice(0, start)}${value.slice(cursor)}`;
      const nextBoundaries = this.boundariesForEdit(value, nextValue, start, cursor, "");
      return this.commit(this.nextTextState(nextValue, start, true, nextBoundaries));
    }
    if (kind === "delete-forward" && cursor < value.length) {
      const end = nextBoundary(boundaries, cursor);
      const nextValue = `${value.slice(0, cursor)}${value.slice(end)}`;
      const nextBoundaries = this.boundariesForEdit(value, nextValue, cursor, end, "");
      return this.commit(this.nextTextState(nextValue, cursor, true, nextBoundaries));
    }
    return success(this.snapshot);
  }

  private nextTextState(
    value: string,
    cursor: number,
    focused: boolean,
    boundaries = this.boundariesFor(value),
  ): TextInputSnapshot {
    const normalizedCursor = cursorBoundary(boundaries, cursor);
    this.#boundariesValue = value;
    this.#boundaries = boundaries;
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      value,
      cursor: normalizedCursor,
      selectionStart: normalizedCursor,
      selectionEnd: normalizedCursor,
      focused,
    });
  }

  private boundariesFor(value: string): readonly number[] {
    if (this.#boundaries !== undefined && this.#boundariesValue === value) {
      return this.#boundaries;
    }
    const boundaries = graphemeBoundaries(value);
    this.#boundariesValue = value;
    this.#boundaries = boundaries;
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
    this.#independentAscii = false;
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

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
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
    if (previous !== undefined && cluster.sourceEnd > previous) {
      boundaries.push(cluster.sourceEnd);
    }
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

type TextCommand =
  | Readonly<{ readonly kind: "focus" }>
  | Readonly<{ readonly kind: "blur" }>
  | Readonly<{ readonly kind: "insert"; readonly text: string }>
  | Readonly<{
      readonly kind: "delete-backward" | "delete-forward" | "left" | "right" | "home" | "end";
    }>;

function textCommand(input: ControllerInput): ControllerResult<TextCommand> {
  if (input.kind === "command") {
    if (input.commandId === "input.focus") return success({ kind: "focus" });
    if (input.commandId === "input.blur") return success({ kind: "blur" });
    if (input.commandId === "input.insert") {
      if (typeof input.text !== "string") {
        return failure(invalidInput("input.insert", "missing text", "text to insert"));
      }
      return success({ kind: "insert", text: input.text });
    }
    const commandIds: Readonly<Record<string, Exclude<TextCommand["kind"], "focus" | "insert">>> = {
      "input.delete-backward": "delete-backward",
      "input.delete-forward": "delete-forward",
      "input.left": "left",
      "input.right": "right",
      "input.home": "home",
      "input.end": "end",
    };
    const kind = commandIds[input.commandId];
    if (kind !== undefined) return success({ kind });
    return failure(invalidInput("input.command", input.commandId, "an input command"));
  }
  if (input.kind === "pointer") {
    if (input.gesture === "activate") return success({ kind: "focus" });
    return failure(invalidInput("input.pointer", input.gesture, "activate"));
  }
  const key = canonicalKey(input.key);
  const modifiers = input.modifiers ?? [];
  const control = controlCommand(key, modifiers);
  if (control !== undefined) return success({ kind: control });
  const edit = EDIT_KEY_COMMANDS[key];
  if (edit !== undefined && onlyShift(modifiers)) return success({ kind: edit });
  if (textInsertionAllowed(modifiers) && isPrintableText(input.key)) {
    return success({ kind: "insert", text: input.key });
  }
  return failure(invalidInput("input.keyboard", input.key, "a supported editing key"));
}

type TextEditKind = Exclude<TextCommand["kind"], "focus" | "blur" | "insert">;

const EDIT_KEY_COMMANDS: Readonly<Record<string, TextEditKind>> = Object.freeze({
  ArrowLeft: "left",
  ArrowRight: "right",
  Backspace: "delete-backward",
  Delete: "delete-forward",
  End: "end",
  Home: "home",
});

const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  end: "End",
  home: "Home",
  "kp-delete": "Delete",
  "kp-end": "End",
  "kp-home": "Home",
  "kp-left": "ArrowLeft",
  "kp-right": "ArrowRight",
  left: "ArrowLeft",
  right: "ArrowRight",
});

const CONTROL_EDIT_COMMANDS: Readonly<Record<string, TextEditKind>> = Object.freeze({
  a: "home",
  b: "left",
  d: "delete-forward",
  e: "end",
  f: "right",
  h: "delete-backward",
});

function canonicalKey(key: string): string {
  return KEY_ALIASES[key] ?? KEY_ALIASES[key.toLowerCase()] ?? key;
}

function controlCommand(key: string, modifiers: readonly string[]): TextEditKind | undefined {
  if (!modifiers.includes("control")) return undefined;
  if (modifiers.some((modifier) => modifier !== "control" && modifier !== "shift")) {
    return undefined;
  }
  return CONTROL_EDIT_COMMANDS[key.toLowerCase()];
}

function onlyShift(modifiers: readonly string[]): boolean {
  return modifiers.length === 0 || (modifiers.length === 1 && modifiers[0] === "shift");
}

function textInsertionAllowed(modifiers: readonly string[]): boolean {
  return onlyShift(modifiers);
}

function isPrintableText(value: string): boolean {
  if (value.length === 0 || !isWellFormedUtf16(value)) return false;
  let hasNonAscii = false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
    if (codePoint > 0x7f) hasNonAscii = true;
  }
  return value.length === 1 || hasNonAscii;
}

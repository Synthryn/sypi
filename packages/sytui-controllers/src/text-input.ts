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
  constructor(options: TextInputControllerOptions = {}) {
    const maxLength = options.maxLength ?? MAX_TEXT_LENGTH;
    if (!isFiniteInteger(maxLength) || maxLength < 1 || maxLength > MAX_TEXT_LENGTH) {
      throw new ControllerInputError(`maxLength must be between 1 and ${MAX_TEXT_LENGTH}`);
    }
    const value = options.value ?? "";
    if (value.length > maxLength) throw new ControllerInputError("initial text exceeds maxLength");
    super(
      Object.freeze({
        kind: "text-input" as const,
        revision: 0n,
        status: "active" as const,
        value,
        cursor: value.length,
        selectionStart: value.length,
        selectionEnd: value.length,
        focused: false,
        maxLength,
      }),
    );
  }

  setValue(value: string): ControllerResult<TextInputSnapshot> {
    if (value.length > this.snapshot.maxLength) {
      return failure(
        invalidInput("input.set-value", String(value.length), "text within maxLength"),
      );
    }
    return this.commit(this.nextTextState(value, value.length, false));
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
    const before = this.snapshot.value.slice(0, this.snapshot.selectionStart);
    const after = this.snapshot.value.slice(this.snapshot.selectionEnd);
    const value = `${before}${text}${after}`;
    if (value.length > this.snapshot.maxLength) {
      return failure(invalidInput("input.insert", String(value.length), "text within maxLength"));
    }
    return this.commit(this.nextTextState(value, before.length + text.length, true));
  }

  private edit(
    kind: "delete-backward" | "delete-forward" | "left" | "right" | "home" | "end",
  ): ControllerResult<TextInputSnapshot> {
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    if (kind === "left")
      return this.commit(this.nextTextState(value, Math.max(0, cursor - 1), true));
    if (kind === "right")
      return this.commit(this.nextTextState(value, Math.min(value.length, cursor + 1), true));
    if (kind === "home") return this.commit(this.nextTextState(value, 0, true));
    if (kind === "end") return this.commit(this.nextTextState(value, value.length, true));
    if (selectionStart !== selectionEnd) {
      const nextValue = `${value.slice(0, selectionStart)}${value.slice(selectionEnd)}`;
      return this.commit(this.nextTextState(nextValue, selectionStart, true));
    }
    if (kind === "delete-backward" && cursor > 0) {
      return this.commit(
        this.nextTextState(`${value.slice(0, cursor - 1)}${value.slice(cursor)}`, cursor - 1, true),
      );
    }
    if (kind === "delete-forward" && cursor < value.length) {
      return this.commit(
        this.nextTextState(`${value.slice(0, cursor)}${value.slice(cursor + 1)}`, cursor, true),
      );
    }
    return success(this.snapshot);
  }

  private nextTextState(value: string, cursor: number, focused: boolean): TextInputSnapshot {
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      value,
      cursor,
      selectionStart: cursor,
      selectionEnd: cursor,
      focused,
    });
  }
}

type TextCommand =
  | Readonly<{ readonly kind: "focus" }>
  | Readonly<{ readonly kind: "insert"; readonly text: string }>
  | Readonly<{
      readonly kind: "delete-backward" | "delete-forward" | "left" | "right" | "home" | "end";
    }>;

function textCommand(input: ControllerInput): ControllerResult<TextCommand> {
  if (input.kind === "command") {
    if (input.commandId === "input.focus") return success({ kind: "focus" });
    if (input.commandId === "input.insert" && input.text !== undefined)
      return success({ kind: "insert", text: input.text });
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
  if (input.key === "Backspace") return success({ kind: "delete-backward" });
  if (input.key === "Delete") return success({ kind: "delete-forward" });
  if (input.key === "ArrowLeft") return success({ kind: "left" });
  if (input.key === "ArrowRight") return success({ kind: "right" });
  if (input.key === "Home") return success({ kind: "home" });
  if (input.key === "End") return success({ kind: "end" });
  if ((input.modifiers ?? []).length === 0 && input.key.length === 1)
    return success({ kind: "insert", text: input.key });
  return failure(invalidInput("input.keyboard", input.key, "a supported editing key"));
}

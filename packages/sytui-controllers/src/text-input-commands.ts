import {
  failure,
  invalidInput,
  success,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";

export type MovementKind =
  | "left"
  | "right"
  | "word-left"
  | "word-right"
  | "home"
  | "end"
  | "document-home"
  | "document-end"
  | "up"
  | "down";

export type DeleteKind =
  | "delete-backward"
  | "delete-forward"
  | "delete-word-backward"
  | "delete-word-forward"
  | "delete-line-backward"
  | "delete-line-forward";

export type CompositionKind =
  | "composition-start"
  | "composition-update"
  | "composition-end"
  | "composition-cancel";

export type TextCommand =
  | Readonly<{
      readonly kind: "focus" | "blur" | "undo" | "redo" | "select-all" | "clear-selection";
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "insert" | "paste" | "composition-update";
      readonly commandId: string;
      readonly text: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{
      readonly kind: "composition-start" | "composition-end";
      readonly commandId: string;
      readonly text?: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{ readonly kind: "composition-cancel"; readonly commandId: string }>
  | Readonly<{
      readonly kind: MovementKind | DeleteKind;
      readonly commandId: string;
      readonly extend: boolean;
    }>;

type CommandKind = TextCommand["kind"];

const COMMAND_KINDS: Readonly<Record<string, CommandKind>> = Object.freeze({
  "input.focus": "focus",
  "input.blur": "blur",
  "input.delete-backward": "delete-backward",
  "input.delete-forward": "delete-forward",
  "input.delete-word-backward": "delete-word-backward",
  "input.delete-word-forward": "delete-word-forward",
  "input.delete-line-backward": "delete-line-backward",
  "input.delete-line-forward": "delete-line-forward",
  "input.paste": "paste",
  "input.composition-start": "composition-start",
  "input.composition-update": "composition-update",
  "input.composition-end": "composition-end",
  "input.composition-cancel": "composition-cancel",
  "input.left": "left",
  "input.right": "right",
  "input.word-left": "word-left",
  "input.word-right": "word-right",
  "input.move-word-left": "word-left",
  "input.move-word-right": "word-right",
  "input.select-left": "left",
  "input.select-right": "right",
  "input.select-word-left": "word-left",
  "input.select-word-right": "word-right",
  "input.select-home": "home",
  "input.select-end": "end",
  "input.select-line-home": "home",
  "input.select-line-end": "end",
  "input.select-document-home": "document-home",
  "input.select-document-end": "document-end",
  "input.select-up": "up",
  "input.select-down": "down",
  "input.home": "document-home",
  "input.end": "document-end",
  "input.line-home": "home",
  "input.line-end": "end",
  "input.document-home": "document-home",
  "input.document-end": "document-end",
  "input.up": "up",
  "input.down": "down",
  "input.move-up": "up",
  "input.move-down": "down",
  "input.undo": "undo",
  "input.redo": "redo",
  "input.select-all": "select-all",
  "input.clear-selection": "clear-selection",
  "input.cancel-selection": "clear-selection",
});

const COMMAND_IDS: Readonly<Record<CommandKind, string>> = Object.freeze({
  focus: "input.focus",
  blur: "input.blur",
  insert: "input.insert",
  paste: "input.paste",
  "composition-start": "input.composition-start",
  "composition-update": "input.composition-update",
  "composition-end": "input.composition-end",
  "composition-cancel": "input.composition-cancel",
  "delete-backward": "input.delete-backward",
  "delete-forward": "input.delete-forward",
  "delete-word-backward": "input.delete-word-backward",
  "delete-word-forward": "input.delete-word-forward",
  "delete-line-backward": "input.delete-line-backward",
  "delete-line-forward": "input.delete-line-forward",
  left: "input.left",
  right: "input.right",
  "word-left": "input.word-left",
  "word-right": "input.word-right",
  home: "input.home",
  end: "input.end",
  "document-home": "input.document-home",
  "document-end": "input.document-end",
  up: "input.up",
  down: "input.down",
  undo: "input.undo",
  redo: "input.redo",
  "select-all": "input.select-all",
  "clear-selection": "input.clear-selection",
});

const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  end: "End",
  enter: "Enter",
  home: "Home",
  kp_delete: "Delete",
  "kp-delete": "Delete",
  kp_end: "End",
  "kp-end": "End",
  kp_home: "Home",
  "kp-home": "Home",
  kp_left: "ArrowLeft",
  "kp-left": "ArrowLeft",
  kp_right: "ArrowRight",
  "kp-right": "ArrowRight",
  kp_up: "ArrowUp",
  "kp-up": "ArrowUp",
  kp_down: "ArrowDown",
  "kp-down": "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  return: "Enter",
});

const CONTROL_EDIT_COMMANDS: Readonly<Record<string, MovementKind | DeleteKind>> = Object.freeze({
  a: "document-home",
  b: "left",
  d: "delete-forward",
  e: "document-end",
  f: "right",
  h: "delete-backward",
  k: "delete-line-forward",
  u: "delete-line-backward",
  w: "delete-word-backward",
});

export function isMovement(kind: TextCommand["kind"]): kind is MovementKind {
  return (
    kind === "left" ||
    kind === "right" ||
    kind === "word-left" ||
    kind === "word-right" ||
    kind === "home" ||
    kind === "end" ||
    kind === "document-home" ||
    kind === "document-end" ||
    kind === "up" ||
    kind === "down"
  );
}

export function isDelete(kind: TextCommand["kind"]): kind is DeleteKind {
  return (
    kind === "delete-backward" ||
    kind === "delete-forward" ||
    kind === "delete-word-backward" ||
    kind === "delete-word-forward" ||
    kind === "delete-line-backward" ||
    kind === "delete-line-forward"
  );
}

export function textCommand(input: ControllerInput): ControllerResult<TextCommand> {
  if (input.kind === "command") {
    return commandInput(
      input.commandId,
      input.text,
      input.compositionCursor,
      input.compositionSelectionStart,
      input.compositionSelectionEnd,
    );
  }
  if (input.kind === "pointer") {
    if (input.gesture === "activate") {
      return success({ kind: "focus", commandId: "input.focus" });
    }
    return failure(invalidInput("input.pointer", input.gesture, "activate"));
  }
  return keyboardInput(input.key, input.modifiers ?? []);
}

function commandInput(
  commandId: string,
  text: string | undefined,
  compositionCursor: number | undefined,
  compositionSelectionStart: number | undefined,
  compositionSelectionEnd: number | undefined,
): ControllerResult<TextCommand> {
  if (
    commandId === "input.insert" ||
    commandId === "input.paste" ||
    commandId === "input.composition-update"
  ) {
    if (typeof text !== "string") {
      return failure(invalidInput(commandId, "missing text", "bounded text"));
    }
    return success({
      kind:
        commandId === "input.insert"
          ? "insert"
          : commandId === "input.paste"
            ? "paste"
            : "composition-update",
      commandId,
      text,
      ...(commandId === "input.composition-update" && compositionCursor !== undefined
        ? { compositionCursor }
        : {}),
      ...(commandId === "input.composition-update" && compositionSelectionStart !== undefined
        ? { compositionSelectionStart }
        : {}),
      ...(commandId === "input.composition-update" && compositionSelectionEnd !== undefined
        ? { compositionSelectionEnd }
        : {}),
    });
  }
  const kind = COMMAND_KINDS[commandId];
  if (kind === undefined || kind === "insert") {
    return failure(invalidInput("input.command", commandId, "an input command"));
  }
  if (
    kind === "focus" ||
    kind === "blur" ||
    kind === "undo" ||
    kind === "redo" ||
    kind === "select-all" ||
    kind === "clear-selection" ||
    kind === "composition-cancel"
  ) {
    return success({ kind, commandId: canonicalCommandId(kind) });
  }
  if (kind === "composition-start" || kind === "composition-end") {
    return success({
      kind,
      commandId: canonicalCommandId(kind),
      ...(text === undefined ? {} : { text }),
      ...(compositionCursor === undefined ? {} : { compositionCursor }),
      ...(compositionSelectionStart === undefined ? {} : { compositionSelectionStart }),
      ...(compositionSelectionEnd === undefined ? {} : { compositionSelectionEnd }),
    });
  }
  if (kind === "paste" || kind === "composition-update") {
    return failure(invalidInput(commandId, "missing text", "bounded text"));
  }
  return success({
    kind,
    commandId: canonicalCommandId(kind),
    extend: commandId.startsWith("input.select-"),
  });
}

function keyboardInput(
  keyInput: string,
  modifiers: readonly string[],
): ControllerResult<TextCommand> {
  const key = canonicalKey(keyInput);
  const command = keyboardCommand(key, modifiers);
  return command === undefined
    ? failure(invalidInput("input.keyboard", keyInput, "a supported editing key"))
    : success(command);
}

function keyboardCommand(key: string, modifiers: readonly string[]): TextCommand | undefined {
  if (modifiers.some((modifier) => !isModifier(modifier))) return undefined;
  const shift = modifiers.includes("shift");
  const control = modifiers.includes("control");
  const meta = modifiers.includes("meta");
  const alt = modifiers.includes("alt");
  return (
    keyboardShortcut(key, shift, control, meta) ??
    keyboardNavigation(key, shift, control || alt, meta) ??
    keyboardDeletion(key, control || alt) ??
    keyboardControlEdit(key, shift, control, meta, alt) ??
    keyboardInsertion(key, control, meta, alt)
  );
}

function keyboardShortcut(
  key: string,
  shift: boolean,
  control: boolean,
  meta: boolean,
): TextCommand | undefined {
  const lower = key.toLowerCase();
  if (meta && lower === "a") return { kind: "select-all", commandId: "input.select-all" };
  if ((meta || control) && lower === "z") {
    return shift
      ? { kind: "redo", commandId: "input.redo" }
      : { kind: "undo", commandId: "input.undo" };
  }
  if (control && lower === "y") return { kind: "redo", commandId: "input.redo" };
  if (meta && (key === "Home" || key === "End")) {
    const kind = key === "Home" ? "document-home" : "document-end";
    return { kind, commandId: canonicalCommandId(kind), extend: shift };
  }
  return undefined;
}

function keyboardNavigation(
  key: string,
  shift: boolean,
  movementModifier: boolean,
  documentModifier: boolean,
): TextCommand | undefined {
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const kind = documentModifier
      ? key === "ArrowLeft"
        ? "home"
        : "end"
      : movementModifier
        ? key === "ArrowLeft"
          ? "word-left"
          : "word-right"
        : key === "ArrowLeft"
          ? "left"
          : "right";
    return { kind, commandId: canonicalCommandId(kind), extend: shift };
  }
  if (key === "ArrowUp" || key === "ArrowDown") {
    const kind = documentModifier
      ? key === "ArrowUp"
        ? "document-home"
        : "document-end"
      : key === "ArrowUp"
        ? "up"
        : "down";
    return { kind, commandId: canonicalCommandId(kind), extend: shift };
  }
  if (key === "Home" || key === "End") {
    const kind = key === "Home" ? "document-home" : "document-end";
    return { kind, commandId: canonicalCommandId(kind), extend: shift };
  }
  return undefined;
}

function keyboardDeletion(key: string, wordModifier: boolean): TextCommand | undefined {
  if (key !== "Backspace" && key !== "Delete") return undefined;
  const kind = wordModifier
    ? key === "Backspace"
      ? "delete-word-backward"
      : "delete-word-forward"
    : key === "Backspace"
      ? "delete-backward"
      : "delete-forward";
  return { kind, commandId: canonicalCommandId(kind), extend: false };
}

function keyboardControlEdit(
  key: string,
  shift: boolean,
  control: boolean,
  meta: boolean,
  alt: boolean,
): TextCommand | undefined {
  if (!control || meta || alt) return undefined;
  const kind = CONTROL_EDIT_COMMANDS[key.toLowerCase()];
  if (kind === undefined) return undefined;
  return { kind, commandId: canonicalCommandId(kind), extend: isMovement(kind) && shift };
}

function keyboardInsertion(
  key: string,
  control: boolean,
  meta: boolean,
  alt: boolean,
): TextCommand | undefined {
  if (key === "Enter" && !control && !meta && !alt) {
    return { kind: "insert", commandId: "input.insert", text: "\n" };
  }
  if (!isPrintableText(key) || control || meta || alt) {
    return undefined;
  }
  return { kind: "insert", commandId: "input.insert", text: key };
}

function canonicalCommandId(kind: CommandKind): string {
  return COMMAND_IDS[kind];
}

function canonicalKey(key: string): string {
  return KEY_ALIASES[key] ?? KEY_ALIASES[key.toLowerCase()] ?? key;
}

function isModifier(modifier: string): boolean {
  return (
    modifier === "shift" || modifier === "control" || modifier === "meta" || modifier === "alt"
  );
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

export function isWellFormedUtf16(value: string): boolean {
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

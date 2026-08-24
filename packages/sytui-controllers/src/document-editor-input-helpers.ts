import { DocumentInputError } from "./document-source.ts";
import type {
  DocumentEditorInputSnapshot,
  DocumentEditorInputViewport,
} from "./document-editor-input-types.ts";
import type { DeleteKind, MovementKind, TextCommand } from "./text-input-commands.ts";

export type CompositionStartCommand = Readonly<{
  readonly kind: "composition-start";
  readonly commandId: string;
  readonly text?: string;
  readonly compositionCursor?: number;
  readonly compositionSelectionStart?: number;
  readonly compositionSelectionEnd?: number;
}>;

export type CompositionUpdateCommand = Readonly<{
  readonly kind: "composition-update";
  readonly commandId: string;
  readonly text: string;
  readonly compositionCursor?: number;
  readonly compositionSelectionStart?: number;
  readonly compositionSelectionEnd?: number;
}>;

export type CompositionEndCommand = Readonly<{
  readonly kind: "composition-end";
  readonly commandId: string;
  readonly text?: string;
  readonly compositionCursor?: number;
  readonly compositionSelectionStart?: number;
  readonly compositionSelectionEnd?: number;
}>;

export type CompositionCancelCommand = Readonly<{
  readonly kind: "composition-cancel";
  readonly commandId: string;
}>;

export type CompositionCommand =
  | CompositionStartCommand
  | CompositionUpdateCommand
  | CompositionEndCommand
  | CompositionCancelCommand;

const MAX_DOCUMENT_INPUT_VIEWPORT_DIMENSION = 65_536;

export function isMovement(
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

export function isCompositionCommand(command: TextCommand): command is CompositionCommand {
  return (
    command.kind === "composition-start" ||
    command.kind === "composition-update" ||
    command.kind === "composition-end" ||
    command.kind === "composition-cancel"
  );
}

export function isCompositionSafeCommand(command: TextCommand): boolean {
  return isCompositionCommand(command) || command.kind === "focus" || command.kind === "blur";
}

export function isDelete(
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

export function sameInputSnapshot(
  left: DocumentEditorInputSnapshot,
  right: DocumentEditorInputSnapshot,
): boolean {
  const leftComposition = left.composition;
  const rightComposition = right.composition;
  return (
    left.generation === right.generation &&
    left.revision === right.revision &&
    left.length === right.length &&
    left.lineCount === right.lineCount &&
    left.cursor === right.cursor &&
    left.selectionStart === right.selectionStart &&
    left.selectionEnd === right.selectionEnd &&
    left.focused === right.focused &&
    left.value === right.value &&
    left.viewport.topLine === right.viewport.topLine &&
    left.viewport.leftColumn === right.viewport.leftColumn &&
    left.viewport.width === right.viewport.width &&
    left.viewport.height === right.viewport.height &&
    left.canUndo === right.canUndo &&
    left.canRedo === right.canRedo &&
    ((leftComposition === null && rightComposition === null) ||
      (leftComposition !== null &&
        rightComposition !== null &&
        leftComposition.start === rightComposition.start &&
        leftComposition.end === rightComposition.end &&
        leftComposition.text === rightComposition.text &&
        leftComposition.cursor === rightComposition.cursor &&
        leftComposition.selectionStart === rightComposition.selectionStart &&
        leftComposition.selectionEnd === rightComposition.selectionEnd))
  );
}

export function boundedOption(
  value: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new DocumentInputError(
      `${name} must be a bounded integer between ${minimum} and ${maximum}`,
    );
  }
  return value;
}

export function boundedViewport(
  viewport: DocumentEditorInputViewport | undefined,
): DocumentEditorInputViewport {
  const next = {
    topLine: viewport?.topLine ?? 0,
    leftColumn: viewport?.leftColumn ?? 0,
    width: viewport?.width ?? 80,
    height: viewport?.height ?? 24,
  };
  for (const [name, value] of Object.entries(next)) {
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > MAX_DOCUMENT_INPUT_VIEWPORT_DIMENSION ||
      ((name === "width" || name === "height") && value < 1)
    ) {
      throw new DocumentInputError(
        `${name} must be a bounded ${name === "width" || name === "height" ? "positive" : "non-negative"} integer`,
      );
    }
  }
  return Object.freeze(next);
}

import { cursorBoundary, graphemeBoundaries } from "./text-input-graphemes.ts";
import { isWellFormedUtf16 } from "./text-input-commands.ts";
import {
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerResult,
} from "./shared.ts";

/** Bounded composing text keeps IME previews from becoming an untracked buffer. */
export const MAX_TEXT_INPUT_COMPOSITION_LENGTH = 16_384;

export interface TextInputComposition {
  /** UTF-16 range currently owned by the composing text. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Absolute UTF-16 caret offset at a grapheme boundary in the composed value. */
  readonly cursor: number;
}

/**
 * Capabilities a host may rely on when routing editor input.
 *
 * Paste and composition are commands rather than guessed keyboard sequences:
 * hosts that have a native parser can forward their bounded text directly.
 */
export interface TextInputCapabilities {
  readonly multiline: true;
  readonly selection: true;
  readonly undoRedo: true;
  readonly paste: "command";
  readonly composition: "command";
}

export const TEXT_INPUT_CAPABILITIES: TextInputCapabilities = Object.freeze({
  multiline: true,
  selection: true,
  undoRedo: true,
  paste: "command",
  composition: "command",
});

export function validateCompositionCursor(
  text: string,
  cursor: number,
  operation = "input.composition-update",
): ControllerResult<number> {
  if (!isWellFormedUtf16(text) || text.length > MAX_TEXT_INPUT_COMPOSITION_LENGTH) {
    return failure(
      invalidInput(
        operation,
        String(text.length),
        `well-formed text no longer than ${MAX_TEXT_INPUT_COMPOSITION_LENGTH}`,
      ),
    );
  }
  if (!isFiniteInteger(cursor) || cursor < 0 || cursor > text.length) {
    return failure(
      invalidInput(operation, String(cursor), "an integer caret offset within the composing text"),
    );
  }
  const boundaries = graphemeBoundaries(text);
  if (cursorBoundary(boundaries, cursor) !== cursor) {
    return failure(
      invalidInput(operation, String(cursor), "a UTF-16 caret offset at a grapheme boundary"),
    );
  }
  return success(cursor);
}

export function sameComposition(
  left: TextInputComposition | null,
  right: TextInputComposition | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.start === right.start &&
    left.end === right.end &&
    left.text === right.text &&
    left.cursor === right.cursor
  );
}

export function snapshotComposition(
  composition: TextInputComposition | null,
): TextInputComposition | null {
  if (composition === null) return null;
  return Object.freeze({
    start: composition.start,
    end: composition.end,
    text: composition.text,
    cursor: composition.cursor,
  });
}

/** Bounded composing text keeps IME previews from becoming an untracked buffer. */
export const MAX_TEXT_INPUT_COMPOSITION_LENGTH = 16_384;

export interface TextInputComposition {
  /** UTF-16 range currently owned by the composing text. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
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

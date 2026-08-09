import { extractBracketedPaste, fingerprint, isLongPaste, normalizePastedText } from "./paste.ts";

export const DEFAULT_DOUBLE_PASTE_WINDOW_MS = 3_000;

type TerminalInputDecision = { readonly consume?: boolean; readonly data?: string } | undefined;

interface PendingPaste {
  readonly pasteHash: string;
  readonly editorHash: string;
  readonly armedAt: number;
}

export interface PasteEditor {
  getEditorText(): string;
  setEditorText(text: string): void;
}

export interface DoublePasteOptions {
  readonly now?: () => number;
  readonly scheduleAfterInput?: (callback: () => void) => void;
  readonly windowMs?: number;
  readonly warn?: (message: string) => void;
}

const EXPANSION_WARNING =
  "sypi-editor: could not expand pasted text, normal paste behavior preserved";

export function createDoublePasteHandler(
  editor: PasteEditor,
  options: DoublePasteOptions = {},
): (data: string) => TerminalInputDecision {
  const now = options.now ?? Date.now;
  const scheduleAfterInput = options.scheduleAfterInput ?? queueMicrotask;
  const windowMs = options.windowMs ?? DEFAULT_DOUBLE_PASTE_WINDOW_MS;

  let pending: PendingPaste | undefined;
  let generation = 0;
  let warned = false;

  const warnOnce = (): void => {
    if (warned) return;
    warned = true;
    options.warn?.(EXPANSION_WARNING);
  };

  return (data: string): TerminalInputDecision => {
    const rawPaste = extractBracketedPaste(data);
    if (rawPaste === undefined) return undefined;

    const normalizedPaste = normalizePastedText(rawPaste);
    if (!isLongPaste(normalizedPaste)) return undefined;

    const pasteHash = fingerprint(normalizedPaste);
    const observedAt = now();
    if (pending !== undefined && observedAt - pending.armedAt > windowMs) {
      pending = undefined;
    }

    if (pending?.pasteHash === pasteHash) {
      let currentEditorText: string;
      try {
        currentEditorText = editor.getEditorText();
      } catch {
        pending = undefined;
        warnOnce();
        return undefined;
      }

      if (fingerprint(currentEditorText) === pending.editorHash) {
        try {
          editor.setEditorText(currentEditorText);
        } catch {
          pending = undefined;
          warnOnce();
          return undefined;
        }
        pending = undefined;
        generation += 1;
        return { consume: true };
      }
    }

    let editorTextBeforePaste: string;
    try {
      editorTextBeforePaste = editor.getEditorText();
    } catch {
      pending = undefined;
      warnOnce();
      return undefined;
    }

    const currentGeneration = ++generation;
    scheduleAfterInput(() => {
      if (currentGeneration !== generation) return;
      try {
        const editorTextAfterPaste = editor.getEditorText();
        if (editorTextAfterPaste === editorTextBeforePaste) return;
        pending = {
          pasteHash,
          editorHash: fingerprint(editorTextAfterPaste),
          armedAt: now(),
        };
      } catch {
        pending = undefined;
        warnOnce();
      }
    });

    return undefined;
  };
}

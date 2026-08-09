import { extractBracketedPaste, fingerprint, isLongPaste, normalizePastedText } from "./paste.js";
export const DEFAULT_DOUBLE_PASTE_WINDOW_MS = 3_000;
const EXPANSION_WARNING =
  "sypi-editor: could not expand pasted text, normal paste behavior preserved";
export function createDoublePasteHandler(editor, options = {}) {
  const now = options.now ?? Date.now;
  const scheduleAfterInput = options.scheduleAfterInput ?? queueMicrotask;
  const windowMs = options.windowMs ?? DEFAULT_DOUBLE_PASTE_WINDOW_MS;
  let pending;
  let generation = 0;
  let warned = false;
  const warnOnce = () => {
    if (warned) return;
    warned = true;
    options.warn?.(EXPANSION_WARNING);
  };
  return (data) => {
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
      let currentEditorText;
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
    let editorTextBeforePaste;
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

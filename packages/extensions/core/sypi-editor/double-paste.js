import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  fingerprint,
  isLongPaste,
  normalizePastedText,
} from "./paste.js";
export const DEFAULT_DOUBLE_PASTE_WINDOW_MS = 3_000;
const EXPANSION_WARNING =
  "sypi-editor: could not expand pasted text, normal paste behavior preserved";
function partialStartLength(value) {
  const maximum = Math.min(value.length, BRACKETED_PASTE_START.length - 1);
  for (let length = maximum; length > 0; length -= 1) {
    if (BRACKETED_PASTE_START.startsWith(value.slice(-length))) return length;
  }
  return 0;
}
function drainFramedInput(buffer) {
  const segments = [];
  let remainder = buffer;
  while (remainder !== "") {
    const start = remainder.indexOf(BRACKETED_PASTE_START);
    if (start === -1) {
      const held = partialStartLength(remainder);
      const text = remainder.slice(0, remainder.length - held);
      if (text !== "") segments.push({ kind: "text", value: text });
      return { segments, remainder: remainder.slice(remainder.length - held) };
    }
    if (start > 0) {
      segments.push({ kind: "text", value: remainder.slice(0, start) });
      remainder = remainder.slice(start);
      continue;
    }
    const end = remainder.indexOf(BRACKETED_PASTE_END, BRACKETED_PASTE_START.length);
    if (end === -1) return { segments, remainder };
    const frameEnd = end + BRACKETED_PASTE_END.length;
    segments.push({
      kind: "paste",
      raw: remainder.slice(BRACKETED_PASTE_START.length, end),
      framed: remainder.slice(0, frameEnd),
    });
    remainder = remainder.slice(frameEnd);
  }
  return { segments, remainder };
}
export function createDoublePasteHandler(editor, options = {}) {
  const now = options.now ?? Date.now;
  const scheduleAfterInput = options.scheduleAfterInput ?? queueMicrotask;
  const windowMs = options.windowMs ?? DEFAULT_DOUBLE_PASTE_WINDOW_MS;
  let pending;
  let framingBuffer = "";
  let generation = 0;
  let warned = false;
  const warnOnce = () => {
    if (warned) return;
    warned = true;
    options.warn?.(EXPANSION_WARNING);
  };
  return (data) => {
    const framed = drainFramedInput(framingBuffer + data);
    framingBuffer = framed.remainder;
    let output = "";
    let adjacentLongPaste;
    let localPaste;
    let expandAfterInput = false;
    for (const segment of framed.segments) {
      if (segment.kind === "text") {
        output += segment.value;
        adjacentLongPaste = undefined;
        continue;
      }
      const normalizedPaste = normalizePastedText(segment.raw);
      if (!isLongPaste(normalizedPaste)) {
        output += segment.framed;
        adjacentLongPaste = undefined;
        continue;
      }
      const pasteHash = fingerprint(normalizedPaste);
      if (adjacentLongPaste === pasteHash) {
        adjacentLongPaste = undefined;
        localPaste = undefined;
        expandAfterInput = true;
        continue;
      }
      const observedAt = now();
      if (pending !== undefined && observedAt - pending.armedAt > windowMs) {
        pending = undefined;
      }
      if (output === "" && pending?.pasteHash === pasteHash) {
        try {
          const currentEditorText = editor.getEditorText();
          if (fingerprint(currentEditorText) === pending.editorHash) {
            editor.setEditorText(currentEditorText);
            pending = undefined;
            generation += 1;
            adjacentLongPaste = undefined;
            continue;
          }
        } catch {
          pending = undefined;
          warnOnce();
        }
      }
      let editorTextBeforeInput;
      try {
        editorTextBeforeInput = editor.getEditorText();
      } catch {
        pending = undefined;
        warnOnce();
        output += segment.framed;
        adjacentLongPaste = undefined;
        continue;
      }
      output += segment.framed;
      adjacentLongPaste = pasteHash;
      localPaste = { pasteHash, editorTextBeforeInput };
    }
    if (expandAfterInput || localPaste !== undefined) {
      pending = undefined;
      const currentGeneration = ++generation;
      scheduleAfterInput(() => {
        if (currentGeneration !== generation) return;
        try {
          const editorTextAfterInput = editor.getEditorText();
          if (expandAfterInput) editor.setEditorText(editorTextAfterInput);
          if (
            localPaste !== undefined &&
            editorTextAfterInput !== localPaste.editorTextBeforeInput
          ) {
            pending = {
              pasteHash: localPaste.pasteHash,
              editorHash: fingerprint(editorTextAfterInput),
              armedAt: now(),
            };
          }
        } catch {
          pending = undefined;
          warnOnce();
        }
      });
    }
    if (output === data) return undefined;
    return output === "" ? { consume: true } : { data: output };
  };
}

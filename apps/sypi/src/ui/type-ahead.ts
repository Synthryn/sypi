import type { KeyPress } from "./field-keys.ts";

/** A sheet whose search field is mounted but cannot be trusted with keys yet. */
interface Sink {
  readonly edit: (apply: (query: string) => string) => void;
  readonly submit: () => void;
  readonly cancel: () => void;
}

export interface TypeAheadKey extends KeyPress {
  readonly text?: string | null | undefined;
  preventDefault(): void;
  stopPropagation(): void;
}

type Step = (target: Sink) => void;

let sink: Sink | null = null;
/** Keys that arrived after the opening key but before the sheet mounted; null when none is awaited. */
let queue: Step[] | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;
/** Whether a key is the one that opens the sheet. */
let opener: ((event: TypeAheadKey) => boolean) | null = null;

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

/**
 * A new sheet mounts a frame after the key that opened it, and the focus its search field is
 * given is published a frame after that; keys typed in between reach the control beneath or a row.
 * The shell offers every key here first. The sheet's opening keys `arm` it, so keys typed before the
 * sheet exists wait in a queue; the mounted sheet `hold`s it, takes the queue, and keeps its text,
 * Backspace, Enter and Escape until a key that edits in the field (an arrow, Tab, a chord) arrives once the
 * sheet is mounted, or `release`.
 */
export const typeAhead = {
  /** The sheet's opening keys: the shell arms on one as it passes, before the opening action has run. */
  opensWith(match: (event: TypeAheadKey) => boolean): () => void {
    opener = match;
    return () => {
      if (opener === match) opener = null;
    };
  },
  arm(): void {
    sink = null;
    queue ??= [];
    clearTimeout(expiry);
    // An opening key whose action never shows the sheet must not swallow typing for long.
    expiry = setTimeout(() => typeAhead.release(), 1000);
  },
  hold(next: Sink): () => void {
    sink = next;
    for (const step of queue ?? []) step(next);
    queue = null;
    clearTimeout(expiry);
    return () => {
      if (sink === next) sink = null;
    };
  },
  release(): void {
    sink = null;
    queue = null;
    clearTimeout(expiry);
  },
  /** Takes `event` for the sheet; false when none is awaited or the key is not one the sheet takes. */
  take(event: TypeAheadKey): boolean {
    if (sink === null && queue === null) {
      if (opener?.(event) === true) typeAhead.arm();
      return false;
    }
    if (MODIFIER_KEYS.has(event.key)) return false;
    let step: Step | undefined;
    if (event.modifiers.every((name) => name === "shift")) {
      if (typeof event.text === "string" && event.text !== "") {
        const { text } = event;
        step = (target) => target.edit((query) => query + text);
      } else if (event.key === "Backspace") {
        step = (target) => target.edit((query) => Array.from(query).slice(0, -1).join(""));
      } else if (event.key === "Enter" && event.modifiers.length === 0) {
        step = (target) => target.submit();
      } else if (event.key === "Escape" && event.modifiers.length === 0) {
        step = (target) => target.cancel();
      }
    }
    if (step === undefined) {
      // Before the sheet mounts, the key keeps its place in line (it does nothing there: the sheet has no
      // highlight to move yet) instead of ending the wait and sending the arrow to the composer.
      if (sink !== null) {
        typeAhead.release();
        return false;
      }
      step = () => undefined;
    }
    if (sink === null) queue?.push(step);
    else step(sink);
    event.preventDefault();
    event.stopPropagation();
    return true;
  },
};

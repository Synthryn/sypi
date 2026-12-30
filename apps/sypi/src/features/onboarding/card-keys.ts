import type { RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";

export interface KeyEvent {
  readonly key: string;
  readonly shortcutKey?: string;
  readonly modifiers: readonly string[];
  readonly target?: DirectHandle;
  preventDefault(): void;
  stopPropagation(): void;
}

/** The step's own keys besides Enter, Space, Tab and Escape, which a focused button answers itself. */
const STEP_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "s",
  "a",
  "c",
  "d",
  "m",
]);

/**
 * The onboarding card's key handlers, spread on its root. `onKey` is the key field's handler and
 * `field` that read-only field, which holds focus except when Tab puts it on a button.
 */
export function cardKeys(field: RefObject<DirectHandle | null>, onKey: (event: KeyEvent) => void) {
  return {
    // Escape from a focused button does what it does on the key field.
    onKeyDown: (event: KeyEvent): void => {
      if (event.key === "Escape" && event.modifiers.length === 0) onKey(event);
    },
    // The step's keys work from a focused button too: they take focus back to the key field before
    // the scrolling body under the button can read an arrow as a scroll (the host runs capture
    // handlers; the JSX types omit them).
    onKeyDownCapture: (event: KeyEvent): void => {
      if (event.modifiers.length > 0 || !STEP_KEYS.has(event.shortcutKey ?? event.key)) return;
      if (event.target === undefined || event.target.kind === "input") return;
      field.current?.focus();
      onKey(event);
    },
  };
}

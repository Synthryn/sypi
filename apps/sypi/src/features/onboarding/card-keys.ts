import type { RefObject } from "react";
import type { DirectHandle, useFocusManagerRef } from "@synthryn/sytui";

export interface KeyEvent {
  readonly key: string;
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
export function cardKeys(
  focus: ReturnType<typeof useFocusManagerRef>,
  keyBox: RefObject<DirectHandle | null>,
  field: RefObject<DirectHandle | null>,
  onKey: (event: KeyEvent) => void,
) {
  return {
    // Keys from a focused button: Tab and Shift+Tab go round the card's buttons and never leave it
    // for the shell behind, and Escape does what it does on the key field.
    onKeyDown: (event: KeyEvent): void => {
      // Terminals send Shift+Tab as backtab, which arrives as the key "Previous".
      const back =
        (event.key === "Previous" && event.modifiers.length === 0) ||
        (event.key === "Tab" && event.modifiers.length === 1 && event.modifiers[0] === "shift");
      if (back || (event.key === "Tab" && event.modifiers.length === 0)) {
        // Tab skips the key field and its clickable box; the card's only text input is that field.
        const accept = (handle: DirectHandle): boolean =>
          handle.kind !== "input" && handle !== keyBox.current;
        if (back) focus.focusPrevious({ wrap: true, accept });
        else focus.focusNext({ wrap: true, accept });
      } else if (event.key === "Escape" && event.modifiers.length === 0) {
        onKey(event);
        return;
      } else return;
      event.preventDefault();
      event.stopPropagation();
    },
    // The step's keys work from a focused button too: they take focus back to the key field before
    // the scrolling body under the button can read an arrow as a scroll (the host runs capture
    // handlers; the JSX types omit them).
    onKeyDownCapture: (event: KeyEvent): void => {
      if (event.modifiers.length > 0 || !STEP_KEYS.has(event.key)) return;
      if (event.target === undefined || event.target.kind === "input") return;
      field.current?.focus();
      onKey(event);
    },
  };
}

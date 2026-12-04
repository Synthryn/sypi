import { useEffect, type RefObject } from "react";
import type { DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { modalsOpen } from "../../ui/modals-open.ts";

/** Panes and pages that held focus hand it back through the `composer.focus` action. */
export function useFocusAction(
  actions: ActionRegistry,
  input: RefObject<DirectHandle | null>,
): void {
  useEffect(
    () =>
      actions.provide({
        id: "composer.focus",
        title: "Focus the composer",
        palette: false,
        run: () => input.current?.focus(),
      }),
    [actions, input],
  );
}

/** Whether a freshly mounted composer may take focus: crossing the narrow/wide breakpoint remounts it, and under an open sheet that would pull the keys out of the sheet. */
export const mayAutoFocus = (wanted: boolean): boolean => wanted && modalsOpen.get() === 0;

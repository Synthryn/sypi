import { useEffect, type RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { COMPOSER_FIELD_ID, modalsOpen } from "../../ui/modals-open.ts";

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

/**
 * Focus props of the composer's field. A freshly mounted composer takes focus only when no sheet is
 * open: crossing the narrow/wide breakpoint remounts it, and under an open sheet that would pull the
 * keys out of the sheet. The id is where a sheet opened with nothing focused hands the keys back.
 */
export const fieldFocus = (wanted: boolean) => ({
  id: COMPOSER_FIELD_ID,
  autoFocus: wanted && modalsOpen.get() === 0,
});

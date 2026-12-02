import { useEffect, type RefObject } from "react";
import type { DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";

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

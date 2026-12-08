import type { ActionRegistry } from "../actions/registry.ts";
import { PLUGIN_PANEL_CLOSE } from "../features/plugin-views/commands.ts";
import { typeAhead, type TypeAheadKey } from "../ui/type-ahead.ts";

interface ShellKey {
  readonly key: string;
  readonly modifiers: readonly unknown[];
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

/** The keys every presentation's root handles; `panelOpen` is a plugin panel the Escape may close. */
export function shellKeys(actions: ActionRegistry, panelOpen: boolean) {
  return {
    // A sheet that has no focus yet takes the keys typed right after the key that opened it (the host runs capture handlers; the JSX types omit them).
    onKeyDownCapture: (event: TypeAheadKey) => void typeAhead.take(event),
    // Escape that no control, menu or the composer took still closes the newest plugin panel, wherever the focus is.
    onKeyDown: (event: ShellKey) => {
      if (event.key !== "Escape" || event.modifiers.length !== 0 || event.defaultPrevented) return;
      if (!panelOpen || actions.get(PLUGIN_PANEL_CLOSE) === undefined) return;
      event.preventDefault();
      void (async () => {
        await actions.run(PLUGIN_PANEL_CLOSE);
        // A dock card (an ask or permission) can stand in for the composer, which then has no focus action.
        if (actions.get("composer.focus") !== undefined) await actions.run("composer.focus");
      })();
    },
  };
}

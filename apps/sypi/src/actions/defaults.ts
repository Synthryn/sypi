import type { SypiConfig } from "../config/schema.ts";
import type { AppStore } from "../state/app-state.ts";
import type { ThemeCatalog } from "../theme/registry.ts";
import type { ActionRegistry } from "./registry.ts";

export interface ActionDeps {
  readonly store: AppStore;
  readonly catalog: ThemeCatalog;
  readonly exit: () => void;
}

/** The ids of the shipped actions that have a default key, keyed by their `keys` setting. */
export const KEYED_ACTIONS = { themeNext: "theme.next", quit: "app.quit" } as const;

export function registerDefaultActions(registry: ActionRegistry, deps: ActionDeps): void {
  const { store, catalog } = deps;
  const select = (id: string): void => {
    if (catalog.get(id) === undefined) throw new Error(`unknown theme: ${id}`);
    store.set((state) => ({ ...state, themeId: id }));
  };
  registry.register({
    id: "theme.set",
    title: "Switch theme",
    run(id) {
      if (id === undefined) throw new Error("theme.set needs a theme id");
      select(id);
    },
  });
  registry.register({
    id: KEYED_ACTIONS.themeNext,
    title: "Next theme",
    run() {
      const ids = catalog.themes.map((theme) => theme.id);
      const at = ids.indexOf(store.get().themeId);
      const next = ids[(at + 1) % ids.length];
      if (next !== undefined) select(next);
    },
  });
  registry.register({ id: KEYED_ACTIONS.quit, title: "Quit", run: deps.exit });
}

/** The keymap entries: each keyed action bound to the key the user's `keys` setting names. */
export function keyBindings(config: SypiConfig): { id: string; title: string; keys: string }[] {
  return [
    { id: KEYED_ACTIONS.themeNext, title: "Next theme", keys: config.keys.themeNext },
    { id: KEYED_ACTIONS.quit, title: "Quit", keys: config.keys.quit },
  ];
}

import type { AppStore } from "../state/app-state.ts";
import type { Store } from "../state/create-store.ts";
import { themeId } from "./definitions.ts";
import { configFrom, type SypiConfig } from "./schema.ts";
import type { Settings } from "./settings.ts";

/** Keeps the views' config store and the active theme in step with applied setting changes. */
export function bindSettings(
  settings: Settings,
  home: string,
  stores: { readonly config: Store<SypiConfig>; readonly app: AppStore },
): () => void {
  const stopObserving = settings.observe((changes) => {
    if (changes.changed.length > 0) stores.config.set(configFrom(settings, home));
  });
  const stopTheme = settings.handle(themeId).listen((id) => {
    stores.app.set((state) => (state.themeId === id ? state : { ...state, themeId: id }));
  });
  return () => {
    stopObserving();
    stopTheme();
  };
}

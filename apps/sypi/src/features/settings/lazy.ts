import type { Settings } from "../../config/settings.ts";
import type { ThemeCatalog } from "../../theme/registry.ts";
import type { Feature } from "../feature.ts";
import { lazyFeature } from "../lazy.ts";

/**
 * Settings as the client installs it: the page, its panels and previews are imported the first time
 * Settings opens, so none of them is read before the first frame.
 */
export function lazySettings(deps: {
  readonly settings: Settings;
  readonly catalog: ThemeCatalog;
}): Feature {
  return lazyFeature({
    id: "settings",
    actions: [{ id: "settings.open", title: "Settings" }],
    build: async () => (await import("./index.tsx")).settingsFeature(deps),
    // Other screens close Settings before they open: nothing to close, and no reason to load it.
    early: ({ actions }) =>
      actions.provide({
        id: "settings.close",
        title: "Close Settings",
        palette: false,
        run: () => ({ ok: true }),
      }),
  });
}

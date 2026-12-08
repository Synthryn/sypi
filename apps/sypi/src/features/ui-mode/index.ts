import { uiMode } from "../../config/domains/ui.ts";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";

export const UI_MODE_TOGGLE = "ui.mode.toggle";

/** `/ui`: switches between the Full and the Minimal interface and remembers the choice. */
export function uiModeFeature(deps: { readonly settings: Settings }): Feature {
  return {
    id: "ui-mode",
    install({ actions, config }) {
      return actions.provide({
        id: UI_MODE_TOGGLE,
        title: "Switch interface (full or minimal)",
        icon: "panels",
        slash: ["ui"],
        run() {
          const next = config.get().ui.mode === "minimal" ? "full" : "minimal";
          if (!deps.settings.set(uiMode, next, "global").ok)
            deps.settings.set(uiMode, next, "live");
          return {
            ok: true,
            message: next === "minimal" ? "Minimal interface" : "Full interface",
          };
        },
      });
    },
  };
}

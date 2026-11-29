import { keyPreset } from "../../config/domains/key-presets.ts";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";

export const VIM_TOGGLE = "vim.toggle";

/** `/vim`: switches the vim key preset on, or back to the default one, and remembers it. */
export function vimToggleFeature(deps: { readonly settings: Settings }): Feature {
  return {
    id: "vim-toggle",
    install({ actions, config }) {
      return actions.provide({
        id: VIM_TOGGLE,
        title: "Toggle vim keys",
        icon: "keyboard",
        slash: ["vim"],
        run() {
          const next = config.get().keyPresets.preset === "vim" ? "default" : "vim";
          if (!deps.settings.set(keyPreset, next, "global").ok) {
            deps.settings.set(keyPreset, next, "live");
          }
          return { ok: true, message: next === "vim" ? "Vim keys on" : "Vim keys off" };
        },
      });
    },
  };
}

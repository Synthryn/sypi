import { uiMode } from "../../config/domains/ui.ts";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";

export const UI_MODE_TOGGLE = "ui.mode.toggle";

const MODES = ["full", "minimal", "zen"] as const;
const NAMES = { full: "Full", minimal: "Minimal", zen: "Zen" } as const;

/** `/ui [full|minimal|zen]`: picks the interface (no argument: the next one) and remembers the choice. */
export function uiModeFeature(deps: { readonly settings: Settings }): Feature {
  return {
    id: "ui-mode",
    install({ actions, config }) {
      return actions.provide({
        id: UI_MODE_TOGGLE,
        title: "Switch interface (full, minimal or zen)",
        icon: "panels",
        slash: ["ui"],
        run(argument) {
          const current = config.get().ui.mode;
          const named = MODES.find((mode) => mode === argument?.trim().toLowerCase());
          if (argument?.trim() && named === undefined)
            return { ok: false, reason: "Use /ui full, /ui minimal or /ui zen" };
          const next = named ?? MODES[(MODES.indexOf(current) + 1) % MODES.length] ?? "full";
          if (!deps.settings.set(uiMode, next, "global").ok)
            deps.settings.set(uiMode, next, "live");
          return {
            ok: true,
            message: `${NAMES[next]} interface`,
          };
        },
      });
    },
  };
}

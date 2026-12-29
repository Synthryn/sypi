import { PRIVATE_INLINE } from "../../actions/inline-refusals.ts";
import { uiMode } from "../../config/domains/ui.ts";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";

export const UI_MODE_TOGGLE = "ui.mode.toggle";

const MODES = ["full", "minimal", "zen", "inline"] as const;
const NAMES = { full: "Full", minimal: "Minimal", zen: "Zen", inline: "Inline" } as const;

/** `/ui [full|minimal|zen|inline]`: picks the interface (no argument: the next one) and remembers the choice. */
export function uiModeFeature(deps: { readonly settings: Settings }): Feature {
  return {
    id: "ui-mode",
    install({ actions, config }) {
      return actions.provide({
        id: UI_MODE_TOGGLE,
        title: "Switch interface (full, minimal, zen or inline)",
        icon: "panels",
        slash: ["ui"],
        run(argument) {
          const current = config.get().ui.mode;
          const named = MODES.find((mode) => mode === argument?.trim().toLowerCase());
          if (argument?.trim() && named === undefined)
            return { ok: false, reason: "Use /ui full, /ui minimal, /ui zen or /ui inline" };
          const hidden = config.get().privacy.private;
          if (named === "inline" && hidden) return { ok: false, reason: PRIVATE_INLINE };
          // Stepping through the interfaces passes over the one a private session cannot have.
          const offered: readonly (typeof MODES)[number][] = hidden
            ? MODES.filter((mode) => mode !== "inline")
            : MODES;
          const next = named ?? offered[(offered.indexOf(current) + 1) % offered.length] ?? "full";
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

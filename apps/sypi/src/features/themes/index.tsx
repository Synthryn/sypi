import { createElement } from "react";
import type { Feature } from "../feature.ts";
import type { ThemeCatalog } from "../../theme/registry.ts";
import { createStudio } from "./studio.ts";
import { StudioButton, StudioView } from "./view.tsx";

export const THEME_STUDIO_OPEN = "theme.studio";
const OWNER = "theme-studio";

/**
 * The theme studio: edits the design tokens of the current theme with a live preview and saves
 * them as a user theme file (`/theme studio`, the palette, and Settings > Appearance; the theme
 * picker there edits any theme in place). The live
 * catalog hot-reloads the saved file, so the app switches to it without a restart.
 */
export function themeStudioFeature(deps: { readonly catalog: ThemeCatalog }): Feature {
  return {
    id: OWNER,
    install({ slots, actions, app, config }) {
      const studio = createStudio({ app, config, catalog: deps.catalog });
      const sheet = slots.register({
        slot: "palette",
        owner: OWNER,
        op: { kind: "add" },
        render: () => createElement(StudioView, { studio }),
      });
      const section = slots.register({
        slot: "settings.section.appearance",
        owner: OWNER,
        op: { kind: "add" },
        render: () => createElement(StudioButton, { studio }),
      });
      const undoOpen = actions.provide({
        id: THEME_STUDIO_OPEN,
        title: "Theme studio",
        slash: ["studio"],
        run: (id) => studio.open(id),
      });
      // `/theme studio` is the switch command with the word `studio`; a theme with that id wins.
      const original = actions.get("theme.set");
      const undoSet =
        original === undefined
          ? () => undefined
          : actions.provide({
              ...original,
              run: (id, context) => {
                if (id === "studio" && deps.catalog.get("studio") === undefined)
                  return studio.open();
                // A bare `/theme` has no theme to switch to: it opens the theme picker instead of an error.
                if (
                  (id === undefined || id.trim() === "") &&
                  actions.get("settings.open") !== undefined
                )
                  return actions.run("settings.open", "theme.id");
                return original.run(id, context);
              },
            });
      return () => {
        undoSet();
        undoOpen();
        studio.close();
        for (const result of [sheet, section]) if (result.ok) result.registration.dispose();
      };
    },
  };
}

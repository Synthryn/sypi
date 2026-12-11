import { createElement } from "react";
import { MODEL_ROLES } from "../../../../../packages/protocol/src/model-controls.ts";
import { modelRoleSettings } from "../../config/domains/model-roles.ts";
import { SETTINGS } from "../../config/definitions.ts";
import type { Settings } from "../../config/settings.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import type { ThemeCatalog } from "../../theme/registry.ts";
import { FocusHeld } from "../../ui/button.tsx";
import { MODEL_ROLE_PICK } from "../models/index.tsx";
import { slug } from "./model.ts";
import { LivePreview } from "./panels/chat-preview.tsx";
import { createPanels, PanelButtons } from "./panels/index.tsx";
import { THEME } from "./panels/preview.ts";
import { createSettingsPage } from "./state.ts";
import { hideForPage } from "../page.ts";
import { SettingsView } from "./view.tsx";

export const SETTINGS_OPEN = "settings.open";
export const SETTINGS_CLOSE = "settings.close";
const OWNER = "settings";

/**
 * The full-screen Settings page behind `settings.open` (`/settings`, the palette). It needs the
 * live `Settings` to read provenance and write files, so it is built per client like the
 * features that need the runtime.
 */
export function settingsFeature(deps: {
  readonly settings: Settings;
  readonly catalog: ThemeCatalog;
}): Feature {
  return {
    id: "settings",
    install({ slots, actions, config, app, client }) {
      const page = createSettingsPage(deps.settings, SETTINGS, {
        saved: () => config.get().settingsUi.saved,
        blocked: () => config.get().settingsUi.blocked,
        name: (definition, value) =>
          definition.id === THEME
            ? deps.catalog.themes.find((t) => t.id === value)?.name
            : undefined,
        pick: (definition) => {
          if (definition.editor !== undefined) {
            panels.openEditor(definition);
            return Promise.resolve({ ok: true });
          }
          const role = MODEL_ROLES.find((id) => modelRoleSettings[id].id === definition.id);
          return role === undefined
            ? undefined
            : Promise.resolve(actions.run(MODEL_ROLE_PICK, role));
        },
      });
      const context = {
        page,
        config,
        app,
        client,
        slots,
        actions,
        catalog: deps.catalog,
      };
      const panels = createPanels(context);
      for (const tab of new Set(
        panels.all.map((panel) => panel.tab).filter((name) => name !== ""),
      )) {
        slots.declare(`settings.section.${slug(tab)}`, () =>
          createElement(PanelButtons, { panels, tab }),
        );
      }
      // Chat, Composer, Header and Layout show the part of the app they customise, drawn as staged.
      for (const part of ["chat", "composer", "header", "layout"] as const) {
        slots.declare(`settings.section.${part}`, () =>
          createElement(LivePreview, { ctx: context, part }),
        );
      }
      let shown: (() => void) | undefined;
      const show = (slotsOf: SlotRegistry): (() => void) => {
        const held = [
          slotsOf.register({
            slot: "transcript",
            owner: OWNER,
            op: { kind: "replace" },
            priority: 1000,
            // The page's own field keeps the focus: nothing mounted inside it grabs it.
            render: () =>
              createElement(
                FocusHeld.Provider,
                { value: true },
                createElement(SettingsView, { page, panels }),
              ),
          }),
          ...hideForPage(slotsOf, OWNER, 1000),
        ];
        return () => {
          for (const result of held) if (result.ok) result.registration.dispose();
        };
      };
      const sync = (): void => {
        const open = page.state.get().open;
        if (open && shown === undefined) shown = show(slots);
        else if (!open && shown !== undefined) {
          shown();
          shown = undefined;
        }
      };
      const stop = page.state.subscribe(sync);
      const undo = actions.provide({
        id: SETTINGS_OPEN,
        title: "Settings",
        // The id is a setting to select, or a panel (`themes`, `keymap`...) to open in front of the list.
        run: (id) => {
          const panel = panels.all.find((p) => p.id === id);
          page.open(id === undefined || id === "" || panel !== undefined ? undefined : id);
          if (panel !== undefined) panels.open(panel);
        },
      });
      // Other screens (the home dashboard) close Settings through this; staged changes keep it open.
      const undoClose = actions.provide({
        id: SETTINGS_CLOSE,
        title: "Close Settings",
        palette: false,
        run: () =>
          page.state.get().open && !page.close()
            ? { ok: false, reason: "Settings has changes that are not saved" }
            : { ok: true },
      });
      return () => {
        undoClose();
        undo();
        panels.dispose();
        stop();
        shown?.();
        shown = undefined;
      };
    },
  };
}

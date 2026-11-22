import { createElement } from "react";
import { SETTINGS } from "../../config/definitions.ts";
import type { Settings } from "../../config/settings.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { createSettingsPage } from "./state.ts";
import { SettingsView } from "./view.tsx";

export const SETTINGS_OPEN = "settings.open";
const OWNER = "settings";
/** What the page takes over while open: the page replaces the transcript, the rest steps aside. */
const HIDDEN = ["composer", "todos", "intent", "stop", "session.dock"] as const;

/**
 * The full-screen Settings page behind `settings.open` (`/settings`, the palette). It needs the
 * live `Settings` to read provenance and write files, so it is built per client like the
 * features that need the runtime.
 */
export function settingsFeature(deps: { readonly settings: Settings }): Feature {
  return {
    id: "settings",
    install({ slots, actions, config }) {
      const page = createSettingsPage(deps.settings, SETTINGS, {
        saved: () => config.get().settingsUi.saved,
        blocked: () => config.get().settingsUi.blocked,
      });
      let shown: (() => void) | undefined;
      const show = (slotsOf: SlotRegistry): (() => void) => {
        const held = [
          slotsOf.register({
            slot: "transcript",
            owner: OWNER,
            op: { kind: "replace" },
            priority: 1000,
            render: () => createElement(SettingsView, { page }),
          }),
          ...HIDDEN.map((slot) =>
            slotsOf.register({ slot, owner: OWNER, op: { kind: "remove" }, priority: 1000 }),
          ),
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
        run: (id) => page.open(id === undefined || id === "" ? undefined : id),
      });
      return () => {
        undo();
        stop();
        shown?.();
        shown = undefined;
      };
    },
  };
}

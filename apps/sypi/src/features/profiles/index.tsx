import { createElement } from "react";
import { SETTINGS, profilesActive } from "../../config/definitions.ts";
import type { Settings } from "../../config/settings.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { createProfilesPage } from "./page.ts";
import { ProfileStore } from "./store.ts";
import { ProfilesView } from "./view.tsx";

export const PROFILE_PICK = "profile.pick";
const OWNER = "profiles";
const HIDDEN = ["composer", "todos", "intent", "stop", "session.dock"] as const;

/**
 * Profiles with inheritance: the full-screen page behind `/profile`, and the active profile
 * following the `profiles.active` setting live. Runs already in flight keep the configuration
 * they started with; a switch only changes what later work reads.
 */
export function profilesFeature(deps: {
  readonly settings: Settings;
  readonly home: string;
}): Feature {
  return {
    id: "profiles",
    install({ slots, actions, config }) {
      const store = new ProfileStore(deps.home, SETTINGS);
      store.sync();
      const page = createProfilesPage({
        store,
        settings: deps.settings,
        messages: () => config.get().profiles,
      });
      const stopActive = deps.settings.handle(profilesActive).listen((name) => {
        deps.settings.useProfile(name === "" ? undefined : name);
      });
      let shown: (() => void) | undefined;
      const show = (slotsOf: SlotRegistry): (() => void) => {
        const held = [
          slotsOf.register({
            slot: "transcript",
            owner: OWNER,
            op: { kind: "replace" },
            priority: 1000,
            render: () => createElement(ProfilesView, { page, store }),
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
        id: PROFILE_PICK,
        title: "Choose profile",
        run: (name) => {
          if (name === undefined || name === "") page.open();
          else page.switchTo(name);
        },
      });
      return () => {
        undo();
        stop();
        stopActive();
        shown?.();
        shown = undefined;
      };
    },
  };
}

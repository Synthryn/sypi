import { createElement } from "react";
import type { DestinationsSource } from "../../runtime/destinations.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import type { Feature } from "../feature.ts";
import { createTrackerSetup } from "./model.ts";
import { TrackerSetupSheet } from "./view.tsx";

export const TRACKER_SETUP_OPEN = "tracker-setup.open";

/**
 * Guided work tracker setup (palette action `tracker-setup.open`): one form that creates the
 * network destinations the tracker package needs, writes its package settings into the active
 * profile and stores the API key.
 */
export function trackerSetupFeature(deps: {
  readonly destinations: DestinationsSource;
  readonly editor: ProfileEditorSource;
  readonly extensions: ExtensionsSource;
}): Feature {
  return {
    id: "tracker-setup",
    install({ slots, actions, config }) {
      const setup = createTrackerSetup(deps, () => config.get().trackerSetup);
      const sheet = slots.register({
        slot: "palette",
        owner: "tracker-setup",
        op: { kind: "add" },
        render: (() => createElement(TrackerSetupSheet, { setup })) as never,
      });
      const undo = actions.provide({
        id: TRACKER_SETUP_OPEN,
        title: "Connect a work tracker",
        run: () => setup.open(),
      });
      return () => {
        undo();
        setup.close();
        if (sheet.ok) sheet.registration.dispose();
      };
    },
  };
}

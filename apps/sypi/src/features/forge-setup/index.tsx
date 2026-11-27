import { createElement } from "react";
import type { DestinationsSource } from "../../runtime/destinations.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import type { Feature } from "../feature.ts";
import { createForgeSetup } from "./model.ts";
import { ForgeSetupSheet } from "./view.tsx";

export const FORGE_SETUP_OPEN = "forge-setup.open";

/**
 * Guided Git host setup (palette action `forge-setup.open`): one form that creates the network
 * destinations the Git host package needs, writes its package settings into the active profile and
 * stores the token, instead of three separate trips through Destinations, the profile and tokens.
 */
export function forgeSetupFeature(deps: {
  readonly destinations: DestinationsSource;
  readonly editor: ProfileEditorSource;
  readonly extensions: ExtensionsSource;
}): Feature {
  return {
    id: "forge-setup",
    install({ slots, actions, config }) {
      const setup = createForgeSetup(deps, () => config.get().forgeSetup);
      const sheet = slots.register({
        slot: "palette",
        owner: "forge-setup",
        op: { kind: "add" },
        render: (() => createElement(ForgeSetupSheet, { setup })) as never,
      });
      const undo = actions.provide({
        id: FORGE_SETUP_OPEN,
        title: "Connect a Git host",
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

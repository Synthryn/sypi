import { createElement } from "react";
import type { DestinationsSource } from "../../runtime/destinations.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import type { Feature } from "../feature.ts";
import { createHttpSetup } from "./model.ts";
import { HttpSetupSheet } from "./view.tsx";

export const HTTP_SETUP_OPEN = "http-setup.open";

/**
 * Guided HTTP API setup (palette action `http-setup.open`): one form that creates the network
 * destinations an HTTP client package needs, adds them to its package settings in the active profile
 * and stores the token. A plugin button may pass the address and a name (`<url> <name>`) to start from.
 */
export function httpSetupFeature(deps: {
  readonly destinations: DestinationsSource;
  readonly editor: ProfileEditorSource;
  readonly extensions: ExtensionsSource;
}): Feature {
  return {
    id: "http-setup",
    install({ slots, actions, config }) {
      const setup = createHttpSetup(deps, () => config.get().httpSetup);
      const sheet = slots.register({
        slot: "palette",
        owner: "http-setup",
        op: { kind: "add" },
        render: () => createElement(HttpSetupSheet, { setup }),
      });
      const undo = actions.provide({
        id: HTTP_SETUP_OPEN,
        title: "Connect an HTTP API",
        run: (hint) => setup.open(hint),
      });
      return () => {
        undo();
        setup.close();
        if (sheet.ok) sheet.registration.dispose();
      };
    },
  };
}

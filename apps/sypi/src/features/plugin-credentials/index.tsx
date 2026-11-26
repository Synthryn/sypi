import { createElement } from "react";
import type { DestinationsSource } from "../../runtime/destinations.ts";
import type { Feature } from "../feature.ts";
import { createCredentials } from "./model.ts";
import { PluginCredentials, PluginCredentialsSheet } from "./view.tsx";

export const PLUGIN_CREDENTIALS_OPEN = "plugin-credentials.open";

/**
 * The tokens plugins' network destinations ask for: each credential reference a destination names
 * is listed with a "stored" or "not set" chip and a masked field to set, replace or clear it. In
 * the Destinations tab of Settings, below the destinations themselves, and in the palette
 * behind `plugin-credentials.open`. The runtime keeps the
 * secret; nothing here can read it back.
 */
export function pluginCredentialsFeature(deps: { readonly source: DestinationsSource }): Feature {
  return {
    id: "plugin-credentials",
    install({ slots, actions, config }) {
      const credentials = createCredentials(deps.source, () => config.get().pluginCredentials);
      const section = slots.register({
        slot: "settings.section.destinations",
        owner: "plugin-credentials",
        op: { kind: "add" },
        render: (() => createElement(PluginCredentials, { credentials })) as never,
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "plugin-credentials",
        op: { kind: "add" },
        render: (() => createElement(PluginCredentialsSheet, { credentials })) as never,
      });
      const undo = actions.provide({
        id: PLUGIN_CREDENTIALS_OPEN,
        title: "Plugin tokens",
        run: () => credentials.open(),
      });
      return () => {
        undo();
        credentials.close();
        for (const result of [section, sheet]) if (result.ok) result.registration.dispose();
      };
    },
  };
}

import { createElement } from "react";
import type { PluginSecretsSource } from "../../runtime/plugin-secrets.ts";
import type { Feature } from "../feature.ts";
import { createPluginSecrets } from "./model.ts";
import { PluginSecretsSection } from "./view.tsx";

/**
 * The secrets installed packages declare in their manifest (a database password, an API token), in
 * the Plugins tab of Settings (slot `settings.section.plugins`). A secret is entered, replaced and
 * cleared here, per name when it is keyed; the runtime keeps it, hands it only to the package that
 * asks at call time, and nothing here can read it back.
 */
export function pluginSecretsFeature(deps: { readonly source: PluginSecretsSource }): Feature {
  return {
    id: "plugin-secrets",
    install({ slots, config }) {
      const secrets = createPluginSecrets(deps.source, () => config.get().pluginSecrets);
      const section = slots.register({
        slot: "settings.section.plugins",
        owner: "plugin-secrets",
        op: { kind: "add" },
        render: (() => createElement(PluginSecretsSection, { secrets })) as never,
      });
      return () => {
        if (section.ok) section.registration.dispose();
      };
    },
  };
}

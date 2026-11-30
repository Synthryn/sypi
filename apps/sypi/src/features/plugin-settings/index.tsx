import { createElement } from "react";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import type { Feature } from "../feature.ts";
import { createPluginSettings } from "./model.ts";
import { PluginSettingsSection } from "./view.tsx";

/**
 * The settings installed, enabled packages declare in their manifest, as a form per package in the
 * Plugins tab of Settings (slot `settings.section.plugins`). Values go to the package's settings in
 * the active profile; the section of a package that is removed or switched off goes away.
 */
export function pluginSettingsFeature(deps: {
  readonly extensions: ExtensionsSource;
  readonly editor: ProfileEditorSource;
}): Feature {
  return {
    id: "plugin-settings",
    install({ slots, config }) {
      const settings = createPluginSettings(deps, () => config.get().pluginSettings);
      const section = slots.register({
        slot: "settings.section.plugins",
        owner: "plugin-settings",
        op: { kind: "add" },
        render: (() => createElement(PluginSettingsSection, { settings })) as never,
      });
      return () => {
        settings.dispose();
        if (section.ok) section.registration.dispose();
      };
    },
  };
}

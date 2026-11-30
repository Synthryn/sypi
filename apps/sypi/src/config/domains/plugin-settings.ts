import type { SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("pluginSettings", "Plugins", "Package settings", {
  title: ["Title", "Package settings", "Heading of the forms of the settings packages declare."],
  intro: [
    "Introduction",
    "Each installed package that declares settings has a form here. A blank field uses the package's default.",
    "Text under the title.",
  ],
  cardTitle: [
    "Card title",
    "{package} settings",
    "Heading of one package's form; {package} is its name.",
  ],
  saveLabel: [
    "Save button",
    "Save settings",
    "Writes the form to the active profile's package settings.",
  ],
  saved: ["Saved text", "Settings saved", "Shown after a package's settings were saved."],
  defaultHint: [
    "Default hint",
    "default {value}",
    "Hint in an empty field; {value} is the package's default.",
  ],
  onLabel: ["On label", "On", "Button of a yes/no setting that is on."],
  offLabel: ["Off label", "Off", "Button of a yes/no setting that is off."],
  invalid: [
    "Invalid text",
    "{field}: enter {reason}",
    "Shown when a typed value is refused before saving; {field} is the label, {reason} what is accepted.",
  ],
  noProfile: [
    "No profile text",
    "There is no profile to hold the settings",
    "Shown when the runtime lists no profile.",
  ],
  failed: ["Failure text", "{reason}", "Shown when the runtime refuses; {reason} is its words."],
});

export const PLUGIN_SETTINGS_SETTINGS: readonly SettingDefinition<string>[] = labels.list;
export type PluginSettingsConfig = ReturnType<typeof labels.read>;
export const pluginSettingsConfig = labels.read;

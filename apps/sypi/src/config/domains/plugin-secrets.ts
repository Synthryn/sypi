import { textSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";
import { PLUGIN_SETTINGS_SETTINGS } from "./plugin-settings.ts";

const labels = labelSettings("pluginSecrets", "Package secrets", {
  title: ["Title", "Package secrets", "Heading of the list of secrets packages ask for."],
  intro: [
    "Introduction",
    "A secret is kept by SyPi and handed only to the package that asks for it, when it needs it. It is never shown again.",
    "Text under the title.",
  ],
  emptyLabel: [
    "Empty text",
    "No package asks for a secret",
    "Title of the card shown when no installed package declares a secret.",
  ],
  emptyHint: [
    "Empty hint",
    "A package that needs a password or token lists it here to enter.",
    "One line under the empty title.",
  ],
  storedChip: ["Stored chip", "stored", "Chip on a secret that is saved."],
  notSetChip: ["Not set chip", "not set", "Chip on a secret that is not saved."],
  namePlaceholder: [
    "Name hint",
    "Name, such as a connection",
    "Hint in the field naming which value of a secret is entered (a connection, an environment).",
  ],
  valuePlaceholder: ["Value hint", "Paste the secret", "Hint in the secret field."],
  saveLabel: ["Save button", "Save secret", "Stores the secret that was typed."],
  replaceLabel: ["Replace button", "Replace secret", "Stores a new secret over the saved one."],
  clearLabel: ["Clear button", "Clear", "Deletes the saved secret."],
  refreshLabel: ["Refresh button", "Refresh", "Reads the packages and what is saved again."],
  refreshed: ["Refreshed text", "Up to date", "Shown after Refresh read the list again."],
  saved: ["Saved text", "Secret saved", "Shown after a secret was stored."],
  cleared: ["Cleared text", "Secret cleared", "Shown after a secret was deleted."],
  needName: [
    "Name needed text",
    "Enter a name first",
    "Shown when a keyed secret is saved without a name.",
  ],
  badValue: [
    "Unsupported value text",
    "A secret is 4 to 1024 printable ASCII characters; this one has others or is too short or long.",
    "Shown when the secret typed or pasted cannot be stored, before anything is sent.",
  ],
  failed: ["Failure text", "{reason}", "Shown when the runtime refuses; {reason} is its words."],
});

const pluginSecretsMaskGlyph = textSetting({
  id: "pluginSecrets.maskGlyph",
  default: "•",
  description: "Character drawn in place of each typed character of a secret.",
  ui: { tab: "Plugins", group: "Package secrets", label: "Secret mask" },
});

export const PLUGIN_SECRETS_SETTINGS = [
  ...labels.list,
  pluginSecretsMaskGlyph,
  ...PLUGIN_SETTINGS_SETTINGS,
] as const;

export type PluginSecretsConfig = ReturnType<typeof labels.read> & { readonly maskGlyph: string };

export function pluginSecretsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PluginSecretsConfig {
  return { ...labels.read(get), maskGlyph: get(pluginSecretsMaskGlyph) };
}

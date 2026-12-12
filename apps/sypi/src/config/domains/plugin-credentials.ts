import { choiceSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("pluginCredentials", "Plugin tokens", {
  title: ["Title", "Plugin tokens", "Heading of the list of tokens plugins' destinations use."],
  intro: [
    "Introduction",
    "A token is kept by SyPi and sent only to the destinations that name it. It is never shown again.",
    "Text under the title.",
  ],
  emptyLabel: [
    "Empty text",
    "No destination asks for a token",
    "Title of the card shown when no network destination names a credential.",
  ],
  emptyHint: [
    "Empty hint",
    "When a plugin's destination needs a token, it is listed here to paste and save.",
    "One line under the empty title.",
  ],
  storedChip: ["Stored chip", "stored", "Chip on a token that is saved."],
  notSetChip: ["Not set chip", "not set", "Chip on a token that is not saved."],
  usedBy: [
    "Used by text",
    "Used by {destinations}",
    "Lists the destinations that use a token; {destinations} are their ids.",
  ],
  placeholder: ["Field hint", "Paste a token", "Hint in the token field."],
  saveLabel: ["Save button", "Save token", "Stores the token that was typed."],
  replaceLabel: ["Replace button", "Replace token", "Stores a new token over the saved one."],
  clearLabel: ["Clear button", "Clear token", "Deletes the saved token."],
  refreshLabel: ["Refresh button", "Refresh", "Reads the destinations and what is saved again."],
  schemeLabel: [
    "Scheme button",
    "Sent as: {scheme}",
    "Switches how the token is sent; {scheme} is token, Bearer, Bot, Token token=, plain (the bare token as the authorization value), X-API-Key (the bare token in an X-API-Key header), X-Subscription-Token (the bare token in that header, Brave Search) or basic.",
  ],
  closeLabel: ["Close button", "Close", "Closes the sheet."],
  refreshed: ["Refreshed text", "Up to date", "Shown after Refresh read the list again."],
  saved: ["Saved text", "Token saved", "Shown after a token was stored."],
  cleared: ["Cleared text", "Token cleared", "Shown after a token was deleted."],
  failed: ["Failure text", "{reason}", "Shown when the runtime refuses; {reason} is its words."],
});

const pluginCredentialsMaskGlyph = textSetting({
  id: "pluginCredentials.maskGlyph",
  default: "•",
  description: "Character drawn in place of each typed character of a token.",
  ui: { tab: "Destinations", group: "Plugin tokens", label: "Token mask" },
});
const pluginCredentialsScheme = choiceSetting({
  id: "pluginCredentials.defaultScheme",
  default: "token",
  options: [
    "token",
    "Bearer",
    "Bot",
    "Token token=",
    "plain",
    "X-API-Key",
    "X-Subscription-Token",
    "basic",
  ] as const,
  // Header names, shown as typed.
  labels: { "X-API-Key": "X-API-Key", "X-Subscription-Token": "X-Subscription-Token" },
  description:
    "How a new token is sent: in the authorization header with a prefix, as the bare authorization value (plain), bare in an X-API-Key or X-Subscription-Token header, or basic (user and token).",
  ui: { tab: "Destinations", group: "Plugin tokens", label: "Token scheme" },
});

export const PLUGIN_CREDENTIALS_SETTINGS = [
  ...labels.list,
  pluginCredentialsMaskGlyph,
  pluginCredentialsScheme,
] as const;

export type PluginCredentialsConfig = ReturnType<typeof labels.read> & {
  readonly maskGlyph: string;
  readonly defaultScheme:
    | "token"
    | "Bearer"
    | "Bot"
    | "Token token="
    | "plain"
    | "X-API-Key"
    | "X-Subscription-Token"
    | "basic";
};

export function pluginCredentialsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PluginCredentialsConfig {
  return {
    ...labels.read(get),
    maskGlyph: get(pluginCredentialsMaskGlyph),
    defaultScheme: get(pluginCredentialsScheme),
  };
}

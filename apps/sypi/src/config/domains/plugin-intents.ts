import { choiceSetting, intSetting, sensitive, type ReadSetting } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("pluginViews", "Package buttons", {
  clipboardAskText: [
    "Clipboard consent text",
    "{package} asks to read your clipboard. Press the button again to allow it once.",
    "Shown when a package button asks for your clipboard text and asks you first; {package} is the package's name.",
  ],
  selectionAskText: [
    "Selection consent text",
    "{package} asks to read your selected text. Press the button again to allow it once.",
    "Shown when a package button asks for your selected text and asks you first; {package} is the package's name.",
  ],
  clipboardRefusedText: [
    "Clipboard refused text",
    "Reading the clipboard is turned off for package buttons",
    "Shown when a package button asks for your clipboard or selection while the setting is never.",
  ],
  clipboardFailedText: [
    "Clipboard unavailable text",
    "The terminal could not give the text: {reason}",
    "Shown when the terminal did not hand over the clipboard or selection; {reason} is its own words.",
  ],
  clipboardSentText: [
    "Clipboard shared text",
    "Sent to {package}",
    "Shown after your clipboard or selected text went to the package's command.",
  ],
  openAskText: [
    "Open address consent text",
    "{package} asks to open {origin} in your browser. Press the button again to allow it; this site stays allowed for the package until you close SyPi.",
    "Shown when a package button opens an address of a site you have not allowed it yet; {package} is the package's name, {origin} the site.",
  ],
  openStartedText: [
    "Address opened text",
    "Opening {origin} in your browser",
    "Shown after a package button handed an address to your browser; {origin} is the site.",
  ],
  openAddressText: [
    "Address shown text",
    "No browser to open here. The address: {url}",
    "Shown instead of the copied text when it is not sure the address reached your clipboard; {url} is the address.",
  ],
  openCopiedText: [
    "Address copied text",
    "No browser to open here. Copied the address: {url}",
    "Shown instead when the client runs over SSH or the system browser could not start; {url} is the address.",
  ],
});

const read = (id: string, label: string, description: string) =>
  choiceSetting({
    id,
    default: "ask",
    options: ["ask", "allow", "never"] as const,
    description,
    ui: { tab: "Plugins", group: "Package buttons", label },
  });
const pluginViewsClipboardRead = sensitive(
  read(
    "pluginViews.clipboardRead",
    "Packages reading the clipboard",
    "Whether a package button may hand the text on your clipboard to its own command: ask first (press again), always allow, or never.",
  ),
);
const pluginViewsSelectionRead = sensitive(
  read(
    "pluginViews.selectionRead",
    "Packages reading the selection",
    "Whether a package button may hand your selected text (the terminal's primary selection, where it has one) to its own command: ask first, always allow, or never.",
  ),
);
const pluginViewsMaxPayloads = intSetting({
  id: "pluginViews.maxPayloads",
  default: 8,
  min: 0,
  max: 64,
  description:
    "Most long texts one package view may hold for its copy and insert buttons; further ones are ignored. 0 turns long texts off.",
  ui: { tab: "Plugins", group: "Package buttons", label: "Long texts per view" },
});
const pluginViewsMaxPayloadBytes = intSetting({
  id: "pluginViews.maxPayloadBytes",
  default: 32_768,
  min: 256,
  max: 65_536,
  description: "Longest text, in bytes, a package button may copy or insert from a view.",
  ui: { tab: "Plugins", group: "Package buttons", label: "Longest button text (bytes)" },
});

export const PLUGIN_INTENT_SETTINGS = [
  ...labels.list,
  pluginViewsClipboardRead,
  pluginViewsSelectionRead,
  pluginViewsMaxPayloads,
  pluginViewsMaxPayloadBytes,
] as const;

export type PluginIntentsConfig = ReturnType<typeof labels.read> & {
  readonly clipboardRead: "ask" | "allow" | "never";
  readonly selectionRead: "ask" | "allow" | "never";
  readonly maxPayloads: number;
  readonly maxPayloadBytes: number;
};

export function pluginIntentsConfig(get: ReadSetting): PluginIntentsConfig {
  return {
    ...labels.read(get),
    clipboardRead: get(pluginViewsClipboardRead),
    selectionRead: get(pluginViewsSelectionRead),
    maxPayloads: get(pluginViewsMaxPayloads),
    maxPayloadBytes: get(pluginViewsMaxPayloadBytes),
  };
}

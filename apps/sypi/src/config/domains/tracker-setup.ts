import { intSetting, sensitive, textSetting, type SettingDefinition } from "../registry.ts";
import { LOADING_LABEL, labelSettings } from "./label-table.ts";

const labels = labelSettings("trackerSetup", "Destinations", "Work tracker setup", {
  title: ["Title", "Connect a work tracker", "Heading of the guided setup."],
  intro: [
    "Introduction",
    "Creates the network destinations, the package settings and the API key in one step. SyPi only talks to the server you name here, under your workspace.",
    "Text under the title.",
  ],
  urlLabel: ["Server label", "Server", "Caption above the server field."],
  workspaceLabel: ["Workspace label", "Workspace", "Caption above the workspace field."],
  keyLabel: ["API key label", "API key", "Caption above the API key field."],
  urlPlaceholder: [
    "Server hint",
    "Server address, e.g. https://plane.example.org",
    "Hint in the server field.",
  ],
  workspacePlaceholder: [
    "Workspace hint",
    "Workspace slug, from your tracker's address",
    "Hint in the workspace field.",
  ],
  keyPlaceholder: ["API key hint", "API key", "Hint in the API key field."],
  keyRisk: [
    "API key notice",
    "Answers from the server are handed to the plugin, private data included. The key itself is never shown to it.",
    "Shown under the API key field.",
  ],
  connectLabel: ["Connect button", "Connect", "Creates the destinations, settings and key."],
  closeLabel: ["Close button", "Close", "Closes the sheet."],
  done: [
    "Done text",
    "Connected {url}, workspace {workspace}: {count} destinations, settings and key saved",
    "Shown when the setup finished; {url} is the server, {workspace} the workspace, {count} the destinations.",
  ],
  badUrl: [
    "Address error",
    "The server address must be an http(s) URL without a user name, query or fragment",
    "Shown for an unusable server address.",
  ],
  badWorkspace: [
    "Workspace error",
    "The workspace slug uses letters, digits, dots, dashes and underscores",
    "Shown for an unusable workspace slug.",
  ],
  noKey: ["Missing key error", "Paste an API key", "Shown when the API key field is empty."],
  noPackage: [
    "No package text",
    "Install and turn on a work tracker package first",
    "Shown when no installed package supports the guided work tracker setup.",
  ],
  loading: LOADING_LABEL,
  failed: ["Failure text", "{reason}", "Shown when a step is refused; {reason} is its words."],
});

export const trackerSetupReference = sensitive(
  textSetting({
    id: "trackerSetup.credentialReference",
    default: "tracker",
    pattern: /^[a-zA-Z0-9._-]{1,128}$/u,
    expect: "letters, digits, dot, dash and underscore",
    description:
      "Credential reference the setup's destinations name and the API key is stored under.",
    ui: { tab: "Destinations", group: "Work tracker setup", label: "Credential reference" },
  }),
);
export const trackerSetupPrefix = sensitive(
  textSetting({
    id: "trackerSetup.destinationPrefix",
    default: "tracker",
    pattern: /^[a-zA-Z0-9._-]{1,100}$/u,
    expect: "letters, digits, dot, dash and underscore",
    description: "Prefix of the ids of the destinations the setup creates.",
    ui: { tab: "Destinations", group: "Work tracker setup", label: "Destination prefix" },
  }),
);
export const trackerSetupResponseBytes = intSetting({
  id: "trackerSetup.maxResponseBytes",
  default: 32768,
  min: 1024,
  max: 49152,
  description: "Largest response the setup's read destination accepts, in bytes.",
  ui: { tab: "Destinations", group: "Work tracker setup", label: "Response cap" },
});

export const TRACKER_SETUP_SETTINGS = [
  ...labels.list,
  trackerSetupReference,
  trackerSetupPrefix,
  trackerSetupResponseBytes,
] as const;

export type TrackerSetupConfig = ReturnType<typeof labels.read> & {
  readonly credentialReference: string;
  readonly destinationPrefix: string;
  readonly maxResponseBytes: number;
};

export function trackerSetupConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): TrackerSetupConfig {
  return {
    ...labels.read(get),
    credentialReference: get(trackerSetupReference),
    destinationPrefix: get(trackerSetupPrefix),
    maxResponseBytes: get(trackerSetupResponseBytes),
  };
}

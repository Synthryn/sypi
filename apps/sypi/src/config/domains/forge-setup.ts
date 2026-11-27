import { intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("forgeSetup", "Destinations", "Git host setup", {
  title: ["Title", "Connect a Git host", "Heading of the guided setup."],
  intro: [
    "Introduction",
    "Creates the network destinations, the package settings and the token in one step. SyPi only talks to the host you name here.",
    "Text under the title.",
  ],
  urlLabel: ["Server label", "Server", "Caption above the server field."],
  repositoryLabel: ["Repository label", "Repository", "Caption above the repository field."],
  numbersLabel: ["Comment targets label", "Comment on", "Caption above the comment targets field."],
  tokenLabel: ["Token label", "Token", "Caption above the token field."],
  urlPlaceholder: [
    "Server hint",
    "Server address, e.g. https://git.example.org",
    "Hint in the server field.",
  ],
  repositoryPlaceholder: [
    "Repository hint",
    "Repository, owner/name (optional)",
    "Hint in the repository field.",
  ],
  numbersPlaceholder: [
    "Comment targets hint",
    "Pull request or issue numbers the model may comment on, e.g. 7, 9 (optional)",
    "Hint in the field naming the numbers that get a comment destination.",
  ],
  tokenPlaceholder: [
    "Token hint",
    "Access token (optional for public repositories)",
    "Hint in the token field.",
  ],
  tokenRisk: [
    "Token notice",
    "With a token, answers from the server are handed to the plugin, private data included.",
    "Shown under the token field.",
  ],
  connectLabel: ["Connect button", "Connect", "Creates the destinations, settings and token."],
  closeLabel: ["Close button", "Close", "Closes the sheet."],
  done: [
    "Done text",
    "Connected {url}: {count} destinations, settings saved{token}",
    "Shown when the setup finished; {url} is the server, {count} the destinations, {token} says whether a token was stored.",
  ],
  tokenStored: ["Token stored text", " and token stored", "Fills {token} when a token was stored."],
  badUrl: [
    "Address error",
    "The server address must be an http(s) URL without a user name, query or fragment",
    "Shown for an unusable server address.",
  ],
  badRepository: [
    "Repository error",
    "The repository must look like owner/name",
    "Shown for an unusable repository.",
  ],
  badNumbers: [
    "Numbers error",
    "Give whole numbers separated by commas, e.g. 7, 9",
    "Shown for unusable comment targets.",
  ],
  failed: ["Failure text", "{reason}", "Shown when a step is refused; {reason} is its words."],
});

export const forgeSetupOrigin = textSetting({
  id: "forgeSetup.packageOrigin",
  default: "local:sypi-forgejo",
  description: "Origin of the Git host package whose settings the setup writes.",
  ui: { tab: "Destinations", group: "Git host setup", label: "Package origin" },
});
export const forgeSetupPackage = textSetting({
  id: "forgeSetup.packageId",
  default: "forgejo",
  description: "Id of the Git host package whose settings the setup writes.",
  ui: { tab: "Destinations", group: "Git host setup", label: "Package id" },
});
export const forgeSetupReference = textSetting({
  id: "forgeSetup.credentialReference",
  default: "forgejo",
  pattern: /^[a-zA-Z0-9._-]{1,128}$/u,
  expect: "letters, digits, dot, dash and underscore",
  description: "Credential reference the setup's destinations name and the token is stored under.",
  ui: { tab: "Destinations", group: "Git host setup", label: "Credential reference" },
});
export const forgeSetupPrefix = textSetting({
  id: "forgeSetup.destinationPrefix",
  default: "forgejo",
  pattern: /^[a-zA-Z0-9._-]{1,100}$/u,
  expect: "letters, digits, dot, dash and underscore",
  description: "Prefix of the ids of the destinations the setup creates.",
  ui: { tab: "Destinations", group: "Git host setup", label: "Destination prefix" },
});
export const forgeSetupResponseBytes = intSetting({
  id: "forgeSetup.maxResponseBytes",
  default: 32768,
  min: 1024,
  max: 49152,
  description: "Largest response the setup's read destination accepts, in bytes.",
  ui: { tab: "Destinations", group: "Git host setup", label: "Response cap" },
});

export const FORGE_SETUP_SETTINGS = [
  ...labels.list,
  forgeSetupOrigin,
  forgeSetupPackage,
  forgeSetupReference,
  forgeSetupPrefix,
  forgeSetupResponseBytes,
] as const;

export type ForgeSetupConfig = ReturnType<typeof labels.read> & {
  readonly packageOrigin: string;
  readonly packageId: string;
  readonly credentialReference: string;
  readonly destinationPrefix: string;
  readonly maxResponseBytes: number;
};

export function forgeSetupConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ForgeSetupConfig {
  return {
    ...labels.read(get),
    packageOrigin: get(forgeSetupOrigin),
    packageId: get(forgeSetupPackage),
    credentialReference: get(forgeSetupReference),
    destinationPrefix: get(forgeSetupPrefix),
    maxResponseBytes: get(forgeSetupResponseBytes),
  };
}

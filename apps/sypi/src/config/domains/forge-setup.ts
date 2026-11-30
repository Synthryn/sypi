import {
  boolSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { LOADING_LABEL, labelSettings } from "./label-table.ts";

const labels = labelSettings("forgeSetup", "Destinations", "Git host setup", {
  title: ["Title", "Connect a Git host", "Heading of the guided setup."],
  apiTitle: [
    "API title",
    "Connect a Git API",
    "Heading of the guided setup for a host addressed by its API root.",
  ],
  apiUrlPlaceholder: [
    "API address hint",
    "API address, e.g. https://api.github.com",
    "Hint in the server field of the API setup.",
  ],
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
    "Pull request or issue numbers, e.g. 7, 9 (optional)",
    "Hint in the field naming the numbers that get a comment destination.",
  ],
  tokenPlaceholder: [
    "Token hint",
    "Access token (optional for public repositories)",
    "Hint in the token field.",
  ],
  directoryOn: [
    "Directory writes on text",
    "Repository writes: allowed (press to turn off)",
    "Toggle caption while the directory destination will be created.",
  ],
  directoryOff: [
    "Directory writes off text",
    "Repository writes: only the listed endpoints (press to allow all)",
    "Toggle caption while only exact-endpoint destinations will be created.",
  ],
  directoryNotice: [
    "Directory writes notice",
    "Also allows POST, with your token, to anything under {url} (merge, re-run, any comment). Each still needs your approval.",
    "Shown under the toggle; {url} is the repository's API directory.",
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
  noPackage: [
    "No package text",
    "Install and turn on a Git host package first",
    "Shown when no installed package supports the guided Git host setup.",
  ],
  loading: LOADING_LABEL,
  failed: ["Failure text", "{reason}", "Shown when a step is refused; {reason} is its words."],
});

export const forgeSetupReference = sensitive(
  textSetting({
    id: "forgeSetup.credentialReference",
    default: "forgejo",
    pattern: /^[a-zA-Z0-9._-]{1,128}$/u,
    expect: "letters, digits, dot, dash and underscore",
    description:
      "Credential reference the setup's destinations name and the token is stored under.",
    ui: {
      tab: "Destinations",
      group: "Git host setup",
      label: "Credential reference",
    },
  }),
);
export const forgeSetupPrefix = sensitive(
  textSetting({
    id: "forgeSetup.destinationPrefix",
    default: "forgejo",
    pattern: /^[a-zA-Z0-9._-]{1,100}$/u,
    expect: "letters, digits, dot, dash and underscore",
    description: "Prefix of the ids of the destinations the setup creates.",
    ui: {
      tab: "Destinations",
      group: "Git host setup",
      label: "Destination prefix",
    },
  }),
);
export const forgeSetupApiReference = sensitive(
  textSetting({
    id: "forgeSetup.apiCredentialReference",
    default: "git-api",
    pattern: /^[a-zA-Z0-9._-]{1,128}$/u,
    expect: "letters, digits, dot, dash and underscore",
    description:
      "Credential reference the API setup's destinations name and its token is stored under.",
    ui: {
      tab: "Destinations",
      group: "Git host setup",
      label: "API credential reference",
    },
  }),
);
export const forgeSetupApiPrefix = textSetting({
  id: "forgeSetup.apiDestinationPrefix",
  default: "git-api",
  pattern: /^[a-zA-Z0-9._-]{1,100}$/u,
  expect: "letters, digits, dot, dash and underscore",
  description: "Prefix of the ids of the destinations the API setup creates.",
  ui: {
    tab: "Destinations",
    group: "Git host setup",
    label: "API destination prefix",
  },
});
export const forgeSetupDirectoryWrites = sensitive(
  boolSetting({
    id: "forgeSetup.directoryWrites",
    default: true,
    description:
      "Whether the API setup starts with the repository's directory write destination turned on (offered only when the package takes it).",
    ui: {
      tab: "Destinations",
      group: "Git host setup",
      label: "Directory writes by default",
    },
  }),
);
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
  forgeSetupReference,
  forgeSetupPrefix,
  forgeSetupApiReference,
  forgeSetupApiPrefix,
  forgeSetupDirectoryWrites,
  forgeSetupResponseBytes,
] as const;

export type ForgeSetupConfig = ReturnType<typeof labels.read> & {
  readonly credentialReference: string;
  readonly destinationPrefix: string;
  readonly apiCredentialReference: string;
  readonly apiDestinationPrefix: string;
  readonly directoryWrites: boolean;
  readonly maxResponseBytes: number;
};

export function forgeSetupConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ForgeSetupConfig {
  return {
    ...labels.read(get),
    credentialReference: get(forgeSetupReference),
    destinationPrefix: get(forgeSetupPrefix),
    apiCredentialReference: get(forgeSetupApiReference),
    apiDestinationPrefix: get(forgeSetupApiPrefix),
    directoryWrites: get(forgeSetupDirectoryWrites),
    maxResponseBytes: get(forgeSetupResponseBytes),
  };
}

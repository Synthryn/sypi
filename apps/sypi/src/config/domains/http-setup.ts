import {
  choiceSetting,
  intSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { LOADING_LABEL, labelSettings } from "./label-table.ts";

const labels = labelSettings("httpSetup", "HTTP API setup", {
  title: ["Title", "Connect an HTTP API", "Heading of the guided setup."],
  intro: [
    "Introduction",
    "Creates one consented destination per method (GET, POST, PUT, PATCH, DELETE) under the address, stores the token if there is one, and lists them in Settings > Plugins tab > Package settings. Run it again for another API.",
    "Text under the title.",
  ],
  urlLabel: ["Address label", "API address", "Caption above the address field."],
  urlPlaceholder: [
    "Address hint",
    "API root, e.g. https://api.example.com/v1",
    "Hint in the address field.",
  ],
  nameLabel: ["Name label", "Name", "Caption above the name field."],
  namePlaceholder: ["Name hint", "Short name for this API (optional)", "Hint in the name field."],
  tokenLabel: ["Token label", "Token (optional)", "Caption above the token field."],
  tokenPlaceholder: ["Token hint", "Leave empty for an open API", "Hint in the token field."],
  userLabel: [
    "User label",
    "Email or user name (scheme basic)",
    "Caption above the user field, shown when the token is sent as basic.",
  ],
  userPlaceholder: ["User hint", "you@example.com", "Hint in the user field."],
  needUser: [
    "User error",
    "Basic needs the email or user name (without a colon) and a token",
    "Shown when the basic scheme lacks one of them.",
  ],
  tokenRisk: [
    "Token notice",
    "The host adds the token to each request; the package never sees it. Responses from the address are handed to the package.",
    "Shown under the token field.",
  ],
  schemeLabel: [
    "Scheme button",
    "Token sent as: {scheme}",
    "Switches how the token is sent; {scheme} is token, Bearer, Bot, Token token= (PagerDuty), plain (the bare token as the authorization value), X-API-Key, X-Subscription-Token (Brave Search) or basic.",
  ],
  connectLabel: ["Connect button", "Connect", "Creates the destinations, settings and token."],
  closeLabel: ["Close button", "Close", "Closes the sheet."],
  done: [
    "Done text",
    "Connected {url}: {count} destinations{token}, settings saved",
    "Shown when the setup finished; {url} is the address, {count} the destinations, {token} is empty or ' and a token'.",
  ],
  badUrl: [
    "Address error",
    "The address must be an http(s) URL without a user name, query or fragment",
    "Shown for an unusable address.",
  ],
  badName: [
    "Name error",
    "The name uses letters, digits, dots, dashes and underscores (up to 40)",
    "Shown for an unusable name.",
  ],
  noPackage: [
    "No package text",
    "Install and turn on an HTTP client package first",
    "Shown when no installed package supports the guided HTTP API setup.",
  ],
  targetLabel: [
    "Package button",
    "For: {name}",
    "Picks the package the destinations and settings go to; {name} is the package.",
  ],
  chooseTarget: [
    "Choose package button",
    "For: choose a package",
    "Shown on the package button while more than one package is offered and none is chosen.",
  ],
  needTarget: [
    "Package error",
    "Choose which package these destinations are for",
    "Shown when Connect is pressed before a package is chosen.",
  ],
  loading: LOADING_LABEL,
  failed: ["Failure text", "{reason}", "Shown when a step is refused; {reason} is its words."],
});

const httpSetupPrefix = sensitive(
  textSetting({
    id: "httpSetup.destinationPrefix",
    default: "http",
    pattern: /^[a-zA-Z0-9._-]{1,40}$/u,
    expect: "letters, digits, dot, dash and underscore",
    description:
      "Prefix of the ids of the destinations and the credential the setup creates (followed by the name).",
    ui: { tab: "Destinations", group: "HTTP API setup", label: "Destination prefix" },
  }),
);
const httpSetupResponseBytes = intSetting({
  id: "httpSetup.maxResponseBytes",
  default: 32768,
  min: 1024,
  max: 49152,
  description: "Largest response the setup's GET destination accepts, in bytes.",
  ui: { tab: "Destinations", group: "HTTP API setup", label: "Response cap" },
});
const httpSetupScheme = choiceSetting({
  id: "httpSetup.defaultScheme",
  default: "Bearer",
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
  description: "How the token is sent until the person switches it in the form.",
  ui: { tab: "Destinations", group: "HTTP API setup", label: "Token scheme" },
});

export const HTTP_SETUP_SETTINGS = [
  ...labels.list,
  httpSetupPrefix,
  httpSetupResponseBytes,
  httpSetupScheme,
] as const;

export type HttpSetupConfig = ReturnType<typeof labels.read> & {
  readonly destinationPrefix: string;
  readonly maxResponseBytes: number;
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

export function httpSetupConfig(get: <T>(definition: SettingDefinition<T>) => T): HttpSetupConfig {
  return {
    ...labels.read(get),
    destinationPrefix: get(httpSetupPrefix),
    maxResponseBytes: get(httpSetupResponseBytes),
    defaultScheme: get(httpSetupScheme),
  };
}

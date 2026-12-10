import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { labelSettings } from "./label-table.ts";
import { MCP_FIELD_LABELS } from "./mcp-fields.ts";
import { MCP_CLIENT_SETTINGS, mcpClientConfig, type McpClientConfig } from "./mcp-client.ts";

const labels = labelSettings("mcp", "MCP", "MCP servers", {
  title: ["Title", "MCP servers", "Heading of the MCP server list."],
  emptyLabel: [
    "Empty text",
    "No MCP servers configured.",
    "Title of the card shown when no server is configured.",
  ],
  emptyHint: [
    "Empty hint",
    "An MCP server gives the agent more tools; add one to connect it.",
    "One line under the empty title.",
  ],
  addLabel: ["Add button", "Add server", "Label of the button that starts a new server."],
  editLabel: ["Edit button", "Edit", "Label of the button that edits a server."],
  removeLabel: ["Remove button", "Remove", "Label of the button that removes a server."],
  detailsLabel: [
    "Show details button",
    "Show details",
    "Opens a server's tools, variables and the actions that change it.",
  ],
  hideDetailsLabel: ["Hide details button", "Hide details", "Closes a server's details."],
  enableLabel: ["Enable button", "Enable", "Label of the button that turns a server on."],
  disableLabel: ["Disable button", "Disable", "Label of the button that turns a server off."],
  testLabel: [
    "Test button",
    "Test connection",
    "Label of the button that connects to a server to try it.",
  ],
  saveLabel: ["Save button", "Save", "Label of the button that saves the form."],
  cancelLabel: ["Cancel button", "Cancel", "Label of the button that abandons the form."],
  closeLabel: ["Close button", "Close", "Label of the button that closes the panel."],
  removeQuestion: [
    "Remove question",
    "Remove {name} for good?",
    "Asked before a server is removed; {name} is the server.",
  ],
  removeYes: ["Remove confirmation", "Yes, remove", "Label of the button that confirms a removal."],
  namePlaceholder: ["Name hint", "Name", "Hint in the server's name field."],
  idPlaceholder: ["Id hint", "Id (letters, digits, - . _)", "Hint in the server's id field."],
  stdioLabel: [
    "Command choice",
    "Command",
    "Label of the choice for a server started from a command.",
  ],
  remoteLabel: ["URL choice", "URL", "Label of the choice for a server reached by a URL."],
  commandPlaceholder: [
    "Command hint",
    "Absolute path of the program",
    "Hint in the command field.",
  ],
  argsPlaceholder: [
    "Arguments hint",
    "Arguments, separated by spaces",
    "Hint in the arguments field.",
  ],
  urlPlaceholder: ["URL hint", "https://host/mcp", "Hint in the URL field."],
  tokenPlaceholder: ["Token hint", "Bearer token", "Hint in the token field."],
  tokenSet: ["Token set text", "token set", "Shown for a server that has a stored token."],
  tokenKeep: [
    "Token keep text",
    "leave empty to keep the stored token",
    "Hint when editing a server that has a token.",
  ],
  removeTokenLabel: [
    "Remove token button",
    "Remove token",
    "Label of the button that deletes a stored token.",
  ],
  connectedLabel: ["Connected text", "connected", "Status of a connected server."],
  connectingLabel: ["Connecting text", "connecting", "Status of a server being connected."],
  disconnectedLabel: [
    "Disconnected text",
    "not connected",
    "Status of a server that is not connected.",
  ],
  unavailableLabel: [
    "Unavailable text",
    "unavailable",
    "Status of a server that connected but offers nothing.",
  ],
  offLabel: ["Off text", "off", "Status of a server that is turned off."],
  toolsLabel: [
    "Tools heading",
    "Tools ({count})",
    "Heading over a server's tools; {count} is how many.",
  ],
  noToolsLabel: [
    "No tools text",
    "No tools yet. Test the connection to list them.",
    "Shown for a server whose tools are not known.",
  ],
  moreTools: [
    "More tools text",
    "and {count} more",
    "Shown after the listed tools; {count} is how many.",
  ],
  scopeLabel: [
    "Scope text",
    "{scope}",
    "How the scope of a server is written; {scope} is global, project or profile.",
  ],
  envHeading: [
    "Environment heading",
    "Environment",
    "Heading over the variables a command server is started with.",
  ],
  envNamePlaceholder: [
    "Variable name hint",
    "NAME",
    "Hint in the environment variable name field.",
  ],
  envValuePlaceholder: [
    "Variable value hint",
    "value (kept secret)",
    "Hint in the environment variable value field.",
  ],
  envAddLabel: [
    "Add variable button",
    "Add variable",
    "Label of the button that adds the typed environment variable.",
  ],
  envRemoveLabel: [
    "Remove variable button",
    "Remove variable",
    "Label of the button that removes an environment variable.",
  ],
  envKeep: [
    "Variable kept text",
    "value stored",
    "Shown for a variable whose value is already stored.",
  ],
  envEmpty: ["Variable empty text", "no value yet", "Shown for a variable without a stored value."],
  envCount: [
    "Variables count text",
    "{count} env",
    "Shown on a server started with variables; {count} is how many.",
  ],
  testing: ["Testing text", "Connecting...", "Shown while a test connection is running."],
  signInLabel: ["Sign in button", "Sign in", "Label of the button that starts an OAuth sign-in."],
  signOutLabel: [
    "Sign out button",
    "Sign out",
    "Label of the button that revokes and forgets a sign-in.",
  ],
  signedInAs: [
    "Signed in text",
    "Signed in as {account}",
    "Shown for a signed-in server; {account} is who signed in.",
  ],
  expiredLabel: [
    "Expired text",
    "sign-in expired",
    "Shown for a server whose sign-in lapsed and cannot be renewed.",
  ],
  consentText: [
    "Sign-in consent text",
    "{name} asks you to sign in at {origin}. Continue only if you trust that address.",
    "Shown before a sign-in; {name} is the server and {origin} the authorization server.",
  ],
  scopeText: [
    "Requested access text",
    "Access requested: {scope}",
    "Shown in the sign-in consent when scopes are requested; {scope} lists them.",
  ],
  addressLabel: [
    "Sign-in address heading",
    "Open this address in a browser",
    "Heading over the sign-in address.",
  ],
  copyAddress: [
    "Copy address button",
    "Copy address",
    "Label of the button that copies the sign-in address.",
  ],
  copied: ["Copied text", "Copied", "Shown after the sign-in address was copied."],
  pasteHint: [
    "Paste hint",
    "Paste the code, or the address the browser ended on",
    "Hint in the field that takes a pasted sign-in code.",
  ],
  finishLabel: [
    "Finish sign-in button",
    "Finish sign-in",
    "Label of the button that completes a sign-in with the pasted code.",
  ],
  waitingLabel: [
    "Waiting text",
    "Waiting for the browser...",
    "Shown while the runtime waits for the browser to come back.",
  ],
  exchangingLabel: [
    "Completing text",
    "Completing sign-in...",
    "Shown while the runtime trades the code for tokens.",
  ],
  signInFailed: [
    "Sign-in failure text",
    "Sign-in failed: {error}",
    "Shown when a sign-in failed; {error} is why.",
  ],
});

const mcpMaskGlyph = textSetting({
  id: "mcp.maskGlyph",
  default: "\u2022",
  description: "Character shown in place of each character of a secret.",
  ui: { tab: "MCP", group: "MCP servers", label: "Secret mask" },
});
const mcpConfirmRemove = sensitive(
  boolSetting({
    id: "mcp.confirmRemove",
    default: true,
    description: "Ask before a server is removed.",
    ui: { tab: "MCP", group: "MCP servers", label: "Confirm removal" },
  }),
);
const mcpMaxTools = intSetting({
  id: "mcp.maxTools",
  default: 20,
  min: 1,
  max: 500,
  description: "Tools of a server listed before 'and N more'.",
  ui: { tab: "MCP", group: "MCP servers", label: "Tools listed" },
});
const mcpSignInPollMs = intSetting({
  id: "mcp.signInPollMs",
  default: 1000,
  min: 100,
  max: 10_000,
  description: "How often a waiting sign-in asks the runtime whether the browser came back (ms).",
  ui: { tab: "MCP", group: "Sign-in", label: "Sign-in poll interval" },
});
const mcpShowScopes = boolSetting({
  id: "mcp.showScopes",
  default: true,
  description: "List the access a sign-in requests before the person continues.",
  ui: { tab: "MCP", group: "Sign-in", label: "Show requested access" },
});
const mcpNewScope = choiceSetting({
  id: "mcp.newScope",
  default: "global",
  options: ["global", "project", "profile"] as const,
  description: "Where a new server is saved: for every project, this project, or this profile.",
  ui: { tab: "MCP", group: "MCP servers", label: "New server scope" },
});

const mcpConnectTimeoutSeconds = intSetting({
  id: "mcp.connectTimeoutSeconds",
  default: 10,
  min: 1,
  max: 30,
  description:
    "Seconds a server has to start, list its tools and answer a request before it is given up on. Read when a server connects.",
  ui: { tab: "MCP", group: "Connection", label: "Server timeout (seconds)" },
});
const mcpSessionMinutes = intSetting({
  id: "mcp.sessionMinutes",
  default: 30,
  min: 1,
  max: 240,
  description:
    "Minutes a connection to a remote server lives before it is closed and must be connected again. Read when a server connects.",
  ui: { tab: "MCP", group: "Connection", label: "Remote session length (minutes)" },
});
const mcpRenderMarkdownResults = boolSetting({
  id: "mcp.renderMarkdownResults",
  default: true,
  description:
    "Draw a server's plain-text tool result as Markdown in its card. A result that is JSON stays as formatted JSON.",
  ui: { tab: "MCP", group: "MCP servers", label: "Markdown results" },
});

export const MCP_SETTINGS = [
  ...labels.list,
  ...MCP_FIELD_LABELS.list,
  mcpMaskGlyph,
  mcpConfirmRemove,
  mcpMaxTools,
  mcpNewScope,
  mcpSignInPollMs,
  mcpShowScopes,
  mcpConnectTimeoutSeconds,
  mcpSessionMinutes,
  mcpRenderMarkdownResults,
  ...MCP_CLIENT_SETTINGS,
] as const;

export type McpConfig = ReturnType<typeof labels.read> &
  ReturnType<typeof MCP_FIELD_LABELS.read> & {
    readonly maskGlyph: string;
    readonly confirmRemove: boolean;
    readonly maxTools: number;
    readonly newScope: "global" | "project" | "profile";
    readonly signInPollMs: number;
    readonly showScopes: boolean;
    readonly connectTimeoutSeconds: number;
    readonly sessionMinutes: number;
    readonly renderMarkdownResults: boolean;
    readonly client: McpClientConfig;
  };

export function mcpConfig(get: <T>(definition: SettingDefinition<T>) => T): McpConfig {
  return {
    ...labels.read(get),
    ...MCP_FIELD_LABELS.read(get),
    maskGlyph: get(mcpMaskGlyph),
    confirmRemove: get(mcpConfirmRemove),
    maxTools: get(mcpMaxTools),
    newScope: get(mcpNewScope),
    signInPollMs: get(mcpSignInPollMs),
    showScopes: get(mcpShowScopes),
    connectTimeoutSeconds: get(mcpConnectTimeoutSeconds),
    sessionMinutes: get(mcpSessionMinutes),
    renderMarkdownResults: get(mcpRenderMarkdownResults),
    client: mcpClientConfig(get),
  };
}

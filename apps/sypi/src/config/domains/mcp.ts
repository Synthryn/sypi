import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("mcp", "MCP", "MCP servers", {
  title: ["Title", "MCP servers", "Heading of the MCP server list."],
  emptyLabel: ["Empty text", "No MCP servers configured.", "Shown when no server is configured."],
  addLabel: ["Add button", "Add server", "Label of the button that starts a new server."],
  editLabel: ["Edit button", "Edit", "Label of the button that edits a server."],
  removeLabel: ["Remove button", "Remove", "Label of the button that removes a server."],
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
});

export const mcpMaskGlyph = textSetting({
  id: "mcp.maskGlyph",
  default: "\u2022",
  description: "Character shown in place of each character of a secret.",
  ui: { tab: "MCP", group: "MCP servers", label: "Secret mask" },
});
export const mcpConfirmRemove = boolSetting({
  id: "mcp.confirmRemove",
  default: true,
  description: "Ask before a server is removed.",
  ui: { tab: "MCP", group: "MCP servers", label: "Confirm removal" },
});
export const mcpMaxTools = intSetting({
  id: "mcp.maxTools",
  default: 20,
  min: 1,
  max: 500,
  description: "Tools of a server listed before 'and N more'.",
  ui: { tab: "MCP", group: "MCP servers", label: "Tools listed" },
});
export const mcpNewScope = choiceSetting({
  id: "mcp.newScope",
  default: "global",
  options: ["global", "project", "profile"] as const,
  description: "Where a new server is saved: for every project, this project, or this profile.",
  ui: { tab: "MCP", group: "MCP servers", label: "New server scope" },
});

export const MCP_SETTINGS = [
  ...labels.list,
  mcpMaskGlyph,
  mcpConfirmRemove,
  mcpMaxTools,
  mcpNewScope,
] as const;

export type McpConfig = ReturnType<typeof labels.read> & {
  readonly maskGlyph: string;
  readonly confirmRemove: boolean;
  readonly maxTools: number;
  readonly newScope: "global" | "project" | "profile";
};

export function mcpConfig(get: <T>(definition: SettingDefinition<T>) => T): McpConfig {
  return {
    ...labels.read(get),
    maskGlyph: get(mcpMaskGlyph),
    confirmRemove: get(mcpConfirmRemove),
    maxTools: get(mcpMaxTools),
    newScope: get(mcpNewScope),
  };
}

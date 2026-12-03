import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  type SettingDefinition,
} from "../registry.ts";

const UI = { tab: "MCP", group: "Server access" } as const;
const ACCESS = ["off", "ask", "on"] as const;

const injectInstructions = sensitive(
  boolSetting({
    id: "mcp.injectInstructions",
    default: false,
    description:
      "Add the usage notes a connected server sends about itself to the model's instructions. They are untrusted text written by the server, cut to 2 KiB each, and labelled with the server's name. Read when a message is sent.",
    ui: { ...UI, label: "Add server instructions" },
  }),
);
const roots = sensitive(
  choiceSetting({
    id: "mcp.roots",
    default: "ask",
    options: ACCESS,
    description:
      "Whether a server may learn which workspace folders you work in. off: never, and servers are not told this is possible. ask: you are shown the folders and decide once per server. on: every server that asks is told. Read when a server connects.",
    ui: { ...UI, label: "Share workspace folders" },
  }),
);
const readProjectFile = sensitive(
  choiceSetting({
    id: "mcp.readProjectFile",
    default: "off",
    options: ACCESS,
    description:
      "Whether the workspace's .mcp.json lists servers. off: it is not read. ask and on: its servers appear disabled; each exact command needs your approval once before it can start, and environment and header values in the file are ignored.",
    ui: { ...UI, label: "Read project .mcp.json" },
  }),
);
const elicitation = sensitive(
  boolSetting({
    id: "mcp.elicitation",
    default: true,
    description:
      "Whether a connected server may ask you for input in a form. Each question names the server and can be dismissed; links to other pages are always refused. Read when a server connects.",
    ui: { ...UI, label: "Let servers ask questions" },
  }),
);
const elicitationSeconds = intSetting({
  id: "mcp.elicitationSeconds",
  default: 120,
  min: 10,
  max: 600,
  description:
    "Seconds a question from a server (a request for your folders, a form field) waits for your answer before it counts as dismissed.",
  ui: { ...UI, label: "Question wait (seconds)" },
});

export const MCP_CLIENT_SETTINGS = [
  injectInstructions,
  roots,
  readProjectFile,
  elicitation,
  elicitationSeconds,
] as const;

/**
 * What MCP servers may reach in the client: notes, folders, the project file and questions. A type
 * alias, not an interface, so the policy it travels in stays a plain control object.
 */
export type McpClientConfig = {
  readonly injectInstructions: boolean;
  readonly roots: "off" | "ask" | "on";
  readonly readProjectFile: "off" | "ask" | "on";
  readonly elicitation: boolean;
  readonly elicitationSeconds: number;
};

export function mcpClientConfig(get: <T>(definition: SettingDefinition<T>) => T): McpClientConfig {
  return {
    injectInstructions: get(injectInstructions),
    roots: get(roots),
    readProjectFile: get(readProjectFile),
    elicitation: get(elicitation),
    elicitationSeconds: get(elicitationSeconds),
  };
}

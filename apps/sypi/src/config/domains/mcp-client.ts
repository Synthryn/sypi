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
const idleStopMinutes = intSetting({
  id: "mcp.idleStopMinutes",
  default: 5,
  min: 0,
  max: 1440,
  description:
    "Minutes a connected server may go unused before its connection is stopped; it starts again by itself when a message needs it. 0 never stops one. A server is never stopped while a call is running or a message is working. Read when a server connects.",
  ui: { ...UI, group: "Connection", label: "Stop idle servers (minutes)" },
});
const notifications = boolSetting({
  id: "mcp.notifications",
  default: true,
  description:
    "Whether a connected current-protocol server's notices that its tools, prompts or resources changed are acted on: the lists are refreshed on next use. Off: the server is not asked to send them. Read when a server connects.",
  ui: { ...UI, group: "Connection", label: "Act on server notifications" },
});
const notificationDebounceMs = intSetting({
  id: "mcp.notificationDebounceMs",
  default: 500,
  min: 0,
  max: 10_000,
  description:
    "Milliseconds to wait for more server notifications before acting on a burst of them once. 0 acts on each. Read when a server connects.",
  ui: { ...UI, group: "Connection", label: "Notification debounce (ms)" },
});
const shared = boolSetting({
  id: "mcp.shared",
  default: true,
  description:
    "Share one server process between windows and clients of this runtime that use the same profile, workspace, server configuration and credentials, instead of starting one each. A changed configuration starts a new process while the old one stays for those still using it; the last user stops it after the idle window. Read when a server connects.",
  ui: { ...UI, group: "Connection", label: "Share server processes" },
});

const namespaceThreshold = intSetting({
  id: "mcp.namespaceThreshold",
  default: 0,
  min: 0,
  max: 500,
  description:
    "A server that offers more tools than this is shown to the model as one tool: it lists the server's tool names, describes one, or calls one by name with its arguments. Each underlying tool still asks for approval and is granted on its own. 0 shows every tool separately. Read when a message is sent.",
  ui: { ...UI, group: "Connection", label: "Fold big servers into one tool (over N tools)" },
});

export const MCP_CLIENT_SETTINGS = [
  injectInstructions,
  roots,
  readProjectFile,
  elicitation,
  elicitationSeconds,
  idleStopMinutes,
  notifications,
  notificationDebounceMs,
  shared,
  namespaceThreshold,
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
  readonly idleStopMinutes: number;
  readonly notifications: boolean;
  readonly notificationDebounceMs: number;
  readonly shared: boolean;
  readonly namespaceThreshold: number;
};

export function mcpClientConfig(get: <T>(definition: SettingDefinition<T>) => T): McpClientConfig {
  return {
    injectInstructions: get(injectInstructions),
    roots: get(roots),
    readProjectFile: get(readProjectFile),
    elicitation: get(elicitation),
    elicitationSeconds: get(elicitationSeconds),
    idleStopMinutes: get(idleStopMinutes),
    notifications: get(notifications),
    notificationDebounceMs: get(notificationDebounceMs),
    shared: get(shared),
    namespaceThreshold: get(namespaceThreshold),
  };
}

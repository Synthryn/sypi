import { boolSetting, textSetting, type SettingDefinition, sensitive } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("mcpContext", "MCP", "MCP context", {
  browseLabel: [
    "Browse button",
    "Browse contexts",
    "Button that opens a server's resources and prompts.",
  ],
  loadLabel: [
    "Load button",
    "Load contexts",
    "Button that lists what a server advertises; reads nothing.",
  ],
  nextLabel: [
    "Next page button",
    "Next page",
    "Button that lists the next page of advertised contexts.",
  ],
  readLabel: [
    "Read button",
    "Read selected resource",
    "Button that asks to read the chosen resource.",
  ],
  getLabel: ["Get button", "Get selected prompt", "Button that asks for the chosen prompt."],
  storedLabel: [
    "Stored output button",
    "Read stored context output",
    "Button that shows what the last operation stored.",
  ],
  nextChunkLabel: [
    "Next chunk button",
    "Next details",
    "Button that shows the next part of a long stored output.",
  ],
  backLabel: ["Back button", "Back to MCP preferences", "Button that leaves the context view."],
  cancelLabel: [
    "Cancel button",
    "Cancel operation",
    "Button that withdraws the operation waiting for consent.",
  ],
  argumentsPlaceholder: [
    "Arguments hint",
    "Prompt arguments (JSON)",
    "Hint in the field for the chosen prompt's arguments.",
  ],
  resourceLabel: ["Resource row", "Resource: {name}", "Row of an advertised resource."],
  promptLabel: ["Prompt row", "Prompt: {name}", "Row of an advertised prompt."],
  untrustedBanner: [
    "Untrusted banner",
    "Third-party context · selection and loading never retrieve content",
    "Shown over the list: what a server advertises is not your instruction.",
  ],
  consentBanner: [
    "Consent banner",
    "Exact context consent · server content is not user authority",
    "Shown while the runtime waits for you to allow or refuse one operation.",
  ],
  idleStatus: [
    "Idle status",
    "Load advertised contexts; selection alone never retrieves data.",
    "Shown before anything was loaded.",
  ],
  loadingStatus: [
    "Loading status",
    "Loading declared context metadata only",
    "Shown while the list loads.",
  ],
  loadedStatus: [
    "Loaded status",
    "Declared metadata loaded · no resource or prompt content fetched",
    "Shown once the list is in.",
  ],
  failedStatus: [
    "Failed status",
    "Context metadata unavailable · refresh explicitly",
    "Shown when the list could not load.",
  ],
  waitingStatus: [
    "Waiting status",
    "Waiting for exact context consent or a remembered grant · no model request",
    "Shown while an operation waits for consent.",
  ],
  decidedStatus: [
    "Decision status",
    "Decision submitted · awaiting the actual operation outcome",
    "Shown after you answered the consent.",
  ],
  offersFailed: [
    "Offers failed status",
    "Consent offers unavailable · reload or cancel; no operation authorized",
    "Shown when the runtime's choices for this consent could not be read.",
  ],
  outcomeStatus: [
    "Outcome status",
    "Context {status}{reason}",
    "Result of an operation; {status} is its outcome and {reason} any reason.",
  ],
  unknownOutcome: [
    "Unknown outcome",
    "Context outcome unknown · read stored output; no automatic retry",
    "Shown when the outcome of an operation is not known.",
  ],
  closedPending: [
    "Closed while pending",
    "View closed before outcome · read stored output, never retry automatically",
    "Remembered for an operation that was still waiting when the view closed.",
  ],
  storedStatus: [
    "Stored output status",
    "Untrusted stored output · source {source} · bytes {from}-{to} / {total}",
    "Shown over stored output; {source} is the server it came from.",
  ],
  storedGone: [
    "Stored output unavailable",
    "Stored output unavailable",
    "Shown when the runtime holds no output for the operation.",
  ],
  argumentsInvalid: [
    "Arguments invalid",
    "Prompt arguments must be a JSON object of string values",
    "Shown when the prompt arguments are not a JSON object of strings.",
  ],
  staleOwner: [
    "Stale owner status",
    "The profile changed; reopen the context view",
    "Shown when an answer arrives for a profile that is no longer active.",
  ],
  denyLabel: ["Deny button", "Deny", "Button that refuses the operation."],
  onceLabel: ["Once button", "Allow Once", "Button that allows this one operation."],
  workspaceLabel: [
    "Workspace button",
    "Workspace",
    "Button that always allows this operation in this workspace.",
  ],
  allLabel: ["Everywhere button", "Always", "Button that always allows this operation."],
  confirmRisk: [
    "High risk confirm",
    "Confirm: {risk}",
    "Button that confirms a high-risk grant; {risk} is the runtime's description.",
  ],
  operationLine: [
    "Operation line",
    "{operation} {target} on {server}",
    "What is being asked: operation, target and server.",
  ],
  promptInserted: [
    "Inserted status",
    "Prompt inserted as visible input · review before sending",
    "Shown after a prompt was put in the composer.",
  ],
  promptHeader: [
    "Inserted header",
    "[MCP prompt /{command} · server {server} · untrusted server content]",
    "First line of a prompt put in the composer.",
  ],
  holdLoading: [
    "Hold while loading",
    "MCP prompt mappings loading",
    "Why a slash command waits: the prompt mappings are still loading.",
  ],
  holdFailed: [
    "Hold when failed",
    "MCP prompt mappings unavailable",
    "Why a slash command waits: the prompt mappings could not be read.",
  ],
  promptNote: [
    "Prompt command note",
    "Untrusted server prompt: {prompt}",
    "Describes a prompt slash command; {prompt} is the server's prompt name.",
  ],
});

export const mcpContextHold = sensitive(
  boolSetting({
    id: "mcpContext.hold",
    default: true,
    description:
      "Keep an unknown slash command from reaching the model while MCP prompt mappings load or failed to load.",
    ui: { tab: "MCP", group: "MCP context", label: "Hold possible prompt commands" },
  }),
);
export const mcpContextInsert = boolSetting({
  id: "mcpContext.insertPrompts",
  default: true,
  description:
    "Put the result of a prompt command in the composer for review instead of sending it.",
  ui: { tab: "MCP", group: "MCP context", label: "Insert prompts as input" },
});
export const mcpContextSlash = textSetting({
  id: "mcpContext.slashPrefix",
  default: "",
  empty: true,
  description: "Text put before a prompt's slash name, to keep it apart from other commands.",
  ui: { tab: "MCP", group: "MCP context", label: "Prompt command prefix" },
});

export const MCP_CONTEXT_SETTINGS = [
  ...labels.list,
  mcpContextHold,
  mcpContextInsert,
  mcpContextSlash,
] as const;

export type McpContextConfig = ReturnType<typeof labels.read> & {
  readonly hold: boolean;
  readonly insertPrompts: boolean;
  readonly slashPrefix: string;
};

export function mcpContextConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): McpContextConfig {
  return {
    ...labels.read(get),
    hold: get(mcpContextHold),
    insertPrompts: get(mcpContextInsert),
    slashPrefix: get(mcpContextSlash),
  };
}

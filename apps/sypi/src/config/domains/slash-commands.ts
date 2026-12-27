import type { SettingDefinition, ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Slash commands" } as const;

const TEXT = textTable("slashCommands", UI, {
  copyNone: [
    "There is no assistant reply to copy yet.",
    "Copy refusal",
    "Said when /copy finds no assistant reply in the session.",
  ],
  copyNoPrompt: [
    "There is no message of yours to copy yet.",
    "Copy prompt refusal",
    "Said when Copy last prompt finds no message from you in the session.",
  ],
  copyNoCode: [
    "The last reply has no code block.",
    "Copy code refusal: no code",
    "Said when /copy code finds no code block in the last assistant reply.",
  ],
  copyNoBlock: [
    "There is no code block {n}; the last reply has {count}.",
    "Copy code refusal",
    "Said when /copy names a code block the last assistant reply does not have. {n} is the number asked for, {count} how many blocks there are.",
  ],
  copyNoReply: [
    "There is no reply {n}; this session has {count}.",
    "Copy reply refusal",
    "Said when /copy names a reply number the session does not have. {n} is the number asked for, {count} how many replies there are.",
  ],
  copyTitle: [
    "Copy a reply",
    "Copy picker title",
    "Heading of the /copy sheet that lists the replies.",
  ],
  copyReply: [
    "Reply {n}",
    "Copy picker: reply label",
    "Title of a row of the /copy sheet. {n} is the reply's number, counted from the first reply of the session.",
  ],
  retryNone: [
    "There is no earlier message to retry.",
    "Retry refusal",
    "Said when /retry finds no message of yours in the session.",
  ],
  pinNone: [
    "There is no session to pin yet.",
    "Pin refusal",
    "Said when /pin or /unpin runs before the session has any saved state.",
  ],
  pinned: ["Session pinned.", "Pinned notice", "Shown after /pin."],
  unpinned: ["Session unpinned.", "Unpinned notice", "Shown after /unpin."],
  fastOn: [
    "Fast mode on: {provider} requests use the {tier} tier.",
    "Fast mode on notice",
    "Shown after /fast turns a fast tier on. {provider} is the provider id, {tier} the tier.",
  ],
  fastOff: [
    "Fast mode off: {provider} requests send no tier.",
    "Fast mode off notice",
    "Shown after /fast turns a fast tier off. {provider} is the provider id.",
  ],
  fastNone: [
    "{provider} has no fast tier.",
    "Fast mode unavailable notice",
    "Shown when /fast is used while the model's provider has no fast tier. {provider} is the provider id.",
  ],
  fastRefused: [
    "{model} does not take the {tier} tier, so fast mode would do nothing.",
    "Fast mode refused notice",
    "Shown when /fast is used with a model that does not take its provider's fast tier. {model} is the model, {tier} the tier.",
  ],
  fastNoModel: [
    "No model is in use, so /fast cannot tell which provider to change.",
    "Fast mode without a model notice",
    "Shown when /fast is used while no model is selected.",
  ],
  statusTitle: ["Status", "Status title", "Title of the /status sheet."],
  statusVersion: ["Version", "Status: version label", "Label of the version row of /status."],
  statusRuntime: ["Runtime", "Status: runtime label", "Label of the runtime row of /status."],
  statusModel: ["Model", "Status: model label", "Label of the model row of /status."],
  statusProvider: ["Provider", "Status: provider label", "Label of the provider row of /status."],
  statusProfile: ["Profile", "Status: profile label", "Label of the profile row of /status."],
  statusWorkspace: [
    "Workspace",
    "Status: workspace label",
    "Label of the workspace row of /status.",
  ],
  statusConnections: [
    "Connections",
    "Status: connections label",
    "Label of the row of /status that counts signed-in accounts and connected MCP servers.",
  ],
  statusConnectionsValue: [
    "{accounts} accounts, {servers} MCP servers",
    "Status: connections value",
    "The connections row of /status; {accounts} and {servers} are counts.",
  ],
  statusNone: [
    "none",
    "Status: empty value",
    "Shown in /status for a value the runtime does not report.",
  ],
  bugTitle: ["Bug report", "Bug report title", "Heading of the /bug sheet."],
  bugHappened: ["What happened", "Bug report: what happened", "Label of the first field of /bug."],
  bugExpected: [
    "What I expected",
    "Bug report: what I expected",
    "Label of the second field of /bug.",
  ],
  bugEnvironment: [
    "SyPi {version}, {platform}, node {node}\nModel {model}, profile {profile}\nWorkspace {workspace}",
    "Bug report environment",
    "The environment lines of /bug, filled in for you. {version}, {platform}, {node}, {model}, {profile} and {workspace} are filled in.",
  ],
  bugTemplate: [
    "Bug report\n\nWhat happened:\n{happened}\n\nWhat I expected:\n{expected}\n\n{environment}\n",
    "Bug report text",
    "What Copy report puts on the clipboard to send wherever you report bugs; nothing is sent. {happened}, {expected} and {environment} are what the sheet holds.",
  ],
  unknownNotice: [
    "Unknown command {command}",
    "Unknown command notice",
    "Shown under the prompt when a typed command is not one of the commands; nothing is sent. {command} is what was typed, with its prefix.",
  ],
  bugCopy: ["Copy report", "Bug report: copy button", "Copies the report to the clipboard."],
  bugClose: ["Close", "Bug report: close button", "Closes /bug without copying."],
});

export const SLASH_COMMAND_SETTINGS: readonly SettingDefinition[] = Object.values(TEXT);

export type SlashCommandsConfig = TextValues<typeof TEXT>;

export const slashCommandsConfig = (get: ReadSetting): SlashCommandsConfig => textValues(TEXT, get);

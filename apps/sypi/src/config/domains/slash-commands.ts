import type { SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Slash commands" } as const;

const TEXT = textTable("slashCommands", UI, {
  copyNone: [
    "There is no assistant reply to copy yet.",
    "Copy refusal",
    "Said when /copy finds no assistant reply in the session.",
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

export const slashCommandsConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): SlashCommandsConfig => textValues(TEXT, get);

import type { SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Slash commands" } as const;

const TEXT = textTable("slashCommands", UI, {
  logoutAsk: [
    "Sign out of {provider} ({account})?",
    "Sign-out question",
    "What /logout asks before it signs out of the account of the model in use; {provider} and {account} name it.",
  ],
  logoutYes: ["Sign out", "Sign-out button", "The button of /logout that signs out."],
  logoutNo: [
    "Cancel",
    "Sign-out cancel button",
    "The button of /logout that leaves everything as it is.",
  ],
  logoutNone: [
    "No signed-in account to sign out of.",
    "Sign-out refusal",
    "Said when /logout finds no signed-in account for the model in use.",
  ],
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
  bugTemplate: [
    "Bug report\n\nWhat happened:\n\nWhat I expected:\n\nSyPi {version}, {platform}, node {node}\nModel {model}, profile {profile}\nWorkspace {workspace}\n",
    "Bug report text",
    "What /bug puts in the prompt for you to complete and send wherever you report bugs; nothing is sent. {version}, {platform}, {node}, {model}, {profile} and {workspace} are filled in.",
  ],
  bugBusy: [
    "The prompt already holds text; send or clear it, then run /bug.",
    "Bug report refusal",
    "Said when /bug would replace text already in the prompt.",
  ],
});

export const SLASH_COMMAND_SETTINGS: readonly SettingDefinition[] = Object.values(TEXT);

export type SlashCommandsConfig = TextValues<typeof TEXT>;

export const slashCommandsConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): SlashCommandsConfig => textValues(TEXT, get);

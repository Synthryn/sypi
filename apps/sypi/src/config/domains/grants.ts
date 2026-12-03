import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("grants", "Grants", "Grants", {
  title: ["Title", "Permissions", "Heading of the grants list."],
  profileLine: [
    "Profile text",
    "Profile {profile}",
    "Names the profile whose grants are listed; {profile} is its name.",
  ],
  emptyLabel: [
    "Empty text",
    "No permission is granted.",
    "Title of the card shown when the profile holds no grant.",
  ],
  emptyHint: [
    "Empty hint",
    "Permissions appear here when you allow a file, command or network use.",
    "One line under the empty title.",
  ],
  refreshLabel: [
    "Refresh button",
    "Refresh grants",
    "Names the icon button that reads the grants again.",
  ],
  closeLabel: ["Close button", "Close", "Closes the panel."],
  revokeLabel: [
    "Revoke button",
    "Revoke {name}",
    "Revokes one grant; {name} is what it covers, {id} its identifier.",
  ],
  activeLabel: ["Active text", "active", "Status of a grant in effect."],
  revokedLabel: ["Revoked text", "revoked", "Status of a grant that was revoked."],
  workspaceScope: ["Workspace scope text", "this workspace", "Scope of a grant for one workspace."],
  allScope: ["All scope text", "all workspaces", "Scope of a grant for every workspace."],
  fileLine: [
    "File text",
    "{operations} files {kind} {path}",
    "How a file grant is written; {operations}, {kind} (exact or glob) and {path}.",
  ],
  commandLine: [
    "Command text",
    "run {executable} in {cwd}: {mode}",
    "How a command grant is written; {executable}, {cwd} and {mode}.",
  ],
  modeExact: [
    "Exact mode text",
    "these exact arguments",
    "Mode of a command grant for one argument list.",
  ],
  modePositions: [
    "Positions mode text",
    "arguments matching a pattern",
    "Mode of a command grant for argument patterns.",
  ],
  modeProgram: [
    "Program mode text",
    "any arguments (high risk)",
    "Mode of a command grant for any arguments.",
  ],
  pluginLine: [
    "Plugin text",
    "plugin {packageId}: {capability}",
    "How a plugin grant is written; {packageId} and {capability}.",
  ],
  mcpLine: [
    "MCP text",
    "MCP {serverIdentity}: {tool}",
    "How an MCP tool grant is written; {serverIdentity} and {tool}.",
  ],
  mcpContextLine: [
    "MCP context text",
    "MCP {serverIdentity}: {operation} {target}",
    "How an MCP context grant is written.",
  ],
  sourceLine: [
    "Source text",
    "{source} \u00b7 revision {revision}",
    "Where a grant came from and its revision.",
  ],
  sourceManual: [
    "Manual source text",
    "approved by you",
    "Source of a grant made from an approval.",
  ],
  sourceStarter: [
    "Starter source text",
    "starter set",
    "Source of a grant made by confirming a starter.",
  ],
  sourceLegacy: [
    "Legacy source text",
    "migrated",
    "Source of a grant migrated from older settings.",
  ],
  unconfirmed: [
    "Unconfirmed text",
    "Grant change unconfirmed: {reason}. Refresh before retrying.",
    "Shown when a revoke got no answer; {reason} is the error.",
  ],
  revokedNotice: [
    "Revoked notice",
    "Revoked {name}",
    "Shown after a revoke; {name} is what it covered, {id} its identifier.",
  ],
  legacyLine: [
    "Legacy text",
    "Your settings allow running {executable} in {directory}.",
    "How a command program allowed in settings is written; {directory} is the folder or the workspace text.",
  ],
  legacyWorkspace: [
    "Legacy workspace text",
    "the workspace folder",
    "Stands for the directory of an older command authority when it is the workspace root.",
  ],
  starterHeading: [
    "Starter heading",
    "Starter {starter}",
    "Heading over a starter offer; {starter} is its name.",
  ],
  starterNone: [
    "No starter text",
    "No starter grants requested. Review permissions later in Profiles.",
    "Shown when no starter is offered.",
  ],
  starterEffective: [
    "No effective grants text",
    "Effective local grants: none until you confirm.",
    "Says nothing is granted before consent.",
  ],
  starterRisk: [
    "Risk text",
    "Risk: {risk}",
    "Shows the runtime's risk text of a starter; {risk} is it.",
  ],
  starterConfirm: ["Confirm button", "Confirm starter grants", "Grants what the starter lists."],
  starterConfirmed: [
    "Confirmed notice",
    "Starter grants confirmed. Review or revoke them in Profiles.",
    "Shown after confirming a starter.",
  ],
  moreLabel: [
    "More text",
    "and {count} more",
    "Shown after the listed grants; {count} is how many.",
  ],
  unattendedTitle: [
    "Scheduled runs title",
    "Scheduled and heartbeat runs",
    "Heading of the card that sets what runs do while you are away.",
  ],
  unattendedIntro: [
    "Scheduled runs intro",
    "A scheduled or heartbeat run has nobody to ask. Choose what it may do alone. A change applies to runs that start after it.",
    "Explains the scheduled-runs card.",
  ],
  unattendedReadOnly: [
    "Read only button",
    "Read only",
    "Mode where a scheduled run can read but never write, run commands or send.",
  ],
  unattendedPreApproved: [
    "Pre-approved button",
    "Pre-approved",
    "Mode where a scheduled run may act only on the grants you pick.",
  ],
  unattendedWarning: [
    "Pre-approved warning",
    "Warning: with pre-approved on, a scheduled run can write files, run commands and send with no one watching, using only the grants you allow below. Anything else is refused and noted in the run's result. Revoking a grant stops it at once.",
    "Warning shown while pre-approved is chosen.",
  ],
  unattendedPick: [
    "Pick text",
    "Grants a scheduled run may use:",
    "Heading over the list of grants to pre-approve.",
  ],
  unattendedNoGrants: [
    "No grants text",
    "No active grants yet. Approve something in a session first; it will be listed here.",
    "Shown in pre-approved mode when the profile has no active grant to pick.",
  ],
  unattendedAllow: [
    "Allow button",
    "Allow {name} in scheduled runs",
    "Adds a grant to the pre-approved list; {name} is what it covers, {id} its identifier.",
  ],
  unattendedRemove: [
    "Remove button",
    "Stop allowing {name}",
    "Takes a grant off the pre-approved list; {name} is what it covers, {id} its identifier.",
  ],
  unattendedPackagesTitle: [
    "Allowed packages heading",
    "Packages that may start these runs:",
    "Heading over the packages allowed to start scheduled and heartbeat runs.",
  ],
  unattendedDefaultPackages: [
    "Default packages",
    "local:sypi-scheduler/scheduler, local:sypi-heartbeat/heartbeat",
    "Comma-separated origin/id of the packages preselected when you switch to pre-approved.",
  ],
  unattendedPackageAllow: [
    "Allow package button",
    "Allow {package}",
    "Lets a package start pre-approved runs; {package} is its name.",
  ],
  unattendedPackageRemove: [
    "Remove package button",
    "Stop allowing {package}",
    "Stops a package starting pre-approved runs; {package} is its name.",
  ],
  unattendedSaved: [
    "Saved notice",
    "Saved. Runs that start from now on follow it.",
    "Shown after the scheduled-runs setting was saved.",
  ],
  forgetAllLabel: [
    "Forget all button",
    "Forget all remembered approvals",
    "Button that revokes every grant in effect, after asking.",
  ],
  forgetAllQuestion: [
    "Forget all question",
    "Forget all {count} remembered approvals? You will be asked again the next time. Scheduled runs lose the grants they relied on.",
    "Asked before every active grant is revoked; {count} is how many.",
  ],
  forgetConfirmLabel: [
    "Forget all confirm button",
    "Forget all",
    "Confirms forgetting every approval.",
  ],
  forgetKeepLabel: ["Forget all cancel button", "Keep", "Keeps the approvals."],
  forgetDoneNotice: [
    "Forgot notice",
    "Forgot {count} approvals. You will be asked again.",
    "Shown after forgetting all approvals; {count} is how many were revoked.",
  ],
  forgetPartialNotice: [
    "Forgot partly notice",
    "Forgot {done} of {count} approvals; the rest could not be confirmed. Refresh before retrying.",
    "Shown when forgetting stopped part-way; {done} and {count} are counts.",
  ],
  toolsTitle: [
    "Tools title",
    "Tools",
    "Heading of the card that switches the agent's tools on and off.",
  ],
  toolsIntro: [
    "Tools intro",
    "The tools the agent is offered. A tool that is off is never offered, whatever it is allowed.",
    "Explains the tools card.",
  ],
  toolOnLine: ["Tool on text", "{tool}: on", "Line of a tool that is offered; {tool} is its name."],
  toolOffLine: [
    "Tool off text",
    "{tool}: off",
    "Line of a tool that is withheld; {tool} is its name.",
  ],
  toolWithdraw: [
    "Tool off button",
    "Turn off {tool}",
    "Stops offering a tool; {tool} is its name.",
  ],
  toolOffer: ["Tool on button", "Turn on {tool}", "Offers a tool again; {tool} is its name."],
  toolsLast: [
    "Last tool text",
    "At least one tool stays on.",
    "Shown when turning off the only tool left on is refused.",
  ],
  toolsUnsaved: [
    "Tools not saved text",
    "The tool choice was not saved.",
    "Shown when the setting could not be written.",
  ],
  toolsRestart: [
    "Tools restart text",
    "Applies when the runtime next starts.",
    "Shown after a tool switch the running runtime has not read yet.",
  ],
  unattendedFailed: [
    "Failed text",
    "Scheduled runs setting not saved: {reason}",
    "Shown when saving failed; {reason} is the error.",
  ],
});

const grantsListLimit = intSetting({
  id: "grants.listLimit",
  default: 50,
  min: 1,
  max: 1000,
  description: 'Most grants listed before "and more".',
  ui: { tab: "Grants", group: "Grants", label: "List length" },
});
const grantsShowRevoked = boolSetting({
  id: "grants.showRevoked",
  default: false,
  description: "List revoked grants too, with their status; off, a revoked grant leaves the list.",
  ui: { tab: "Grants", group: "Grants", label: "Show revoked" },
});

const grantsAllowForgetAll = boolSetting({
  id: "grants.allowForgetAll",
  default: true,
  description: 'Show "Forget all remembered approvals" in Permissions; it always asks first.',
  ui: { tab: "Grants", group: "Grants", label: "Offer forget all" },
});

export const GRANTS_SETTINGS = [
  ...labels.list,
  grantsListLimit,
  grantsShowRevoked,
  grantsAllowForgetAll,
] as const;

export type GrantsConfig = ReturnType<typeof labels.read> & {
  readonly listLimit: number;
  readonly showRevoked: boolean;
  readonly allowForgetAll: boolean;
};

export function grantsConfig(get: <T>(definition: SettingDefinition<T>) => T): GrantsConfig {
  return {
    ...labels.read(get),
    listLimit: get(grantsListLimit),
    showRevoked: get(grantsShowRevoked),
    allowForgetAll: get(grantsAllowForgetAll),
  };
}

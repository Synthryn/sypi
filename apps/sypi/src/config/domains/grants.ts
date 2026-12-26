import { boolSetting, intSetting, type ReadSetting } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("grants", "Permissions", {
  title: ["Title", "Permissions", "Heading of the permissions list."],
  profileLine: [
    "Profile text",
    "Profile {profile}",
    "Names the profile whose permissions are listed; {profile} is its name.",
  ],
  emptyLabel: [
    "Empty text",
    "No permission is granted.",
    "Title of the card shown when the profile holds no permission.",
  ],
  emptyHint: [
    "Empty hint",
    "Permissions appear here when you allow a file, command or network use.",
    "One line under the empty title.",
  ],
  refreshLabel: [
    "Refresh button",
    "Refresh permissions",
    "Names the icon button that reads the permissions again.",
  ],
  closeLabel: ["Close button", "Close", "Closes the panel."],
  revokeLabel: [
    "Revoke button",
    "Revoke {name}",
    "Revokes one permission; {name} is what it covers, {id} its identifier.",
  ],
  activeLabel: ["Active text", "active", "Status of a permission in effect."],
  revokedLabel: ["Revoked text", "revoked", "Status of a permission that was revoked."],
  expiredLabel: ["Expired text", "expired", "Status of a permission whose time ran out."],
  savedLine: [
    "Saved text",
    "saved {date}",
    "When a permission was given; {date} is the day (UTC).",
  ],
  untilLine: [
    "Until text",
    "until {date}",
    "When a permission stops applying; {date} is the day (UTC).",
  ],
  workspaceScope: [
    "Workspace scope text",
    "this workspace",
    "Scope of a permission for one workspace.",
  ],
  allScope: ["All scope text", "all workspaces", "Scope of a permission for every workspace."],
  fileLine: [
    "File text",
    "{operations} files {kind} {path}",
    "How a file permission is written; {operations}, {kind} (exact or glob) and {path}.",
  ],
  commandLine: [
    "Command text",
    "run {executable} in {cwd}: {mode}",
    "How a command permission is written; {executable}, {cwd} and {mode}.",
  ],
  modeExact: [
    "Exact mode text",
    "these exact arguments",
    "Mode of a command permission for one argument list.",
  ],
  modePositions: [
    "Positions mode text",
    "arguments matching a pattern",
    "Mode of a command permission for argument patterns.",
  ],
  modeProgram: [
    "Program mode text",
    "any arguments (high risk)",
    "Mode of a command permission for any arguments.",
  ],
  pluginLine: [
    "Plugin text",
    "plugin {packageId}: {capability}",
    "How a plugin permission is written; {packageId} and {capability}.",
  ],
  mcpLine: [
    "MCP text",
    "MCP {serverIdentity}: {tool}",
    "How an MCP tool permission is written; {serverIdentity} and {tool}.",
  ],
  mcpContextLine: [
    "MCP context text",
    "MCP {serverIdentity}: {operation} {target}",
    "How an MCP context permission is written.",
  ],
  sourceLine: [
    "Source text",
    "{source} \u00b7 revision {revision}",
    "Where a permission came from and its revision.",
  ],
  sourceManual: [
    "Manual source text",
    "approved by you",
    "Source of a permission made from an approval.",
  ],
  sourceStarter: [
    "Starter source text",
    "starter set",
    "Source of a permission made by confirming a starter.",
  ],
  sourceLegacy: [
    "Legacy source text",
    "migrated",
    "Source of a permission migrated from older settings.",
  ],
  unconfirmed: [
    "Unconfirmed text",
    "Permission change unconfirmed: {reason}. Refresh before retrying.",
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
    "No starter permissions requested. Review permissions later in Profiles.",
    "Shown when no starter is offered.",
  ],
  starterEffective: [
    "No effective permissions text",
    "Effective local permissions: none until you confirm.",
    "Says nothing is granted before consent.",
  ],
  starterRisk: [
    "Risk text",
    "Risk: {risk}",
    "Shows the runtime's risk text of a starter; {risk} is it.",
  ],
  starterConfirm: [
    "Confirm button",
    "Confirm starter permissions",
    "Allows what the starter lists.",
  ],
  starterConfirmed: [
    "Confirmed notice",
    "Starter permissions confirmed. Review or revoke them in Profiles.",
    "Shown after confirming a starter.",
  ],
  moreLabel: [
    "More text",
    "and {count} more",
    "Shown after the listed permissions; {count} is how many.",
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
    "Mode where a scheduled run may act only on the permissions you pick.",
  ],
  unattendedWarning: [
    "Pre-approved warning",
    "Warning: with pre-approved on, a scheduled run can write files, run commands and send with no one watching, using only the permissions you allow below. Anything else is refused and noted in the run's result. Revoking a permission stops it at once.",
    "Warning shown while pre-approved is chosen.",
  ],
  unattendedPick: [
    "Pick text",
    "Permissions a scheduled run may use:",
    "Heading over the list of permissions to pre-approve.",
  ],
  unattendedNoGrants: [
    "No permissions text",
    "No active permissions yet. Approve something in a session first; it will be listed here.",
    "Shown in pre-approved mode when the profile has no active permission to pick.",
  ],
  unattendedAllow: [
    "Allow button",
    "Allow {name} in scheduled runs",
    "Adds a permission to the pre-approved list; {name} is what it covers, {id} its identifier.",
  ],
  unattendedRemove: [
    "Remove button",
    "Stop allowing {name}",
    "Takes a permission off the pre-approved list; {name} is what it covers, {id} its identifier.",
  ],
  unattendedPackagesTitle: [
    "Allowed packages heading",
    "Packages that may start these runs:",
    "Heading over the packages allowed to start scheduled and heartbeat runs.",
  ],
  unattendedDefaultPackages: [
    "Default packages",
    "",
    "Comma-separated origin/id of the packages preselected when you switch to pre-approved, e.g. local:sypi-example/tool.",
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
    "Button that revokes every permission in effect, after asking.",
  ],
  forgetAllQuestion: [
    "Forget all question",
    "Forget all {count} remembered approvals? You will be asked again the next time. Scheduled runs lose the permissions they relied on.",
    "Asked before every active permission is revoked; {count} is how many.",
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
  description: 'Most permissions listed before "and more".',
  ui: { tab: "Permissions", group: "Permissions", label: "List length" },
});
const grantsShowRevoked = boolSetting({
  id: "grants.showRevoked",
  default: false,
  description:
    "List revoked permissions too, with their status; off, a revoked permission leaves the list.",
  ui: { tab: "Permissions", group: "Permissions", label: "Show revoked" },
});

const grantsAllowForgetAll = boolSetting({
  id: "grants.allowForgetAll",
  default: true,
  description: 'Show "Forget all remembered approvals" in Permissions; it always asks first.',
  ui: { tab: "Permissions", group: "Permissions", label: "Offer forget all" },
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

export function grantsConfig(get: ReadSetting): GrantsConfig {
  return {
    ...labels.read(get),
    listLimit: get(grantsListLimit),
    showRevoked: get(grantsShowRevoked),
    allowForgetAll: get(grantsAllowForgetAll),
  };
}

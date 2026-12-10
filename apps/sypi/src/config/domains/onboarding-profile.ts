import type { SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("onboarding", "Interface", "Onboarding profile steps", {
  starterTitle: ["Starter title", "Choose a starter", "Heading of the starter step."],
  starterBody: [
    "Starter text",
    "A starter profile asks for a small set of permissions. Nothing is allowed until you confirm it on the next steps.",
    "Body of the starter step.",
  ],
  starterNoneLabel: [
    "Keep profile label",
    "Keep my current profile",
    "Name of the choice that starts blank when onboarding is run again.",
  ],
  starterNoneSummary: [
    "Keep profile text",
    "Nothing new is created; permissions are asked for as they come up.",
    "Summary of the blank choice when onboarding is run again.",
  ],
  starterNoneRisk: [
    "Keep profile risk",
    "No change",
    "Short risk label of the blank choice when onboarding is run again.",
  ],
  starterNoneDetail: [
    "Keep profile detail",
    "Best if you already set SyPi up the way you like.",
    "Experience line of the blank choice when onboarding is run again.",
  ],
  starterImportLabel: [
    "Import profile label",
    "Import a profile",
    "Name of the blank choice on a first run; the next step brings the files in.",
  ],
  starterImportSummary: [
    "Import profile text",
    "Bring instructions, MCP servers and skills from Codex, Claude Code and more.",
    "Summary of the blank choice on a first run.",
  ],
  starterImportRisk: [
    "Import profile risk",
    "Nothing allowed",
    "Short risk label of the blank choice on a first run.",
  ],
  starterImportDetail: [
    "Import profile detail",
    "You see exactly what it would create first; MCP servers arrive switched off.",
    "Experience line of the blank choice on a first run.",
  ],
  starterGeneralLabel: ["General starter label", "General", "Name of the General starter."],
  starterGeneralSummary: [
    "General starter text",
    "Everyday work: read and edit files in the workspace, run common commands.",
    "Summary of the General starter.",
  ],
  starterGeneralRisk: [
    "General starter risk",
    "Edits files",
    "Short risk label of the General starter.",
  ],
  starterGeneralDetail: [
    "General starter detail",
    "Best for everyday coding. Anything outside the workspace still asks you first.",
    "Experience line of the General starter.",
  ],
  starterReviewLabel: ["Review starter label", "Review", "Name of the Review starter."],
  starterReviewSummary: [
    "Review starter text",
    "Reading only: look through the workspace without changing it.",
    "Summary of the Review starter.",
  ],
  starterReviewRisk: [
    "Review starter risk",
    "Read only",
    "Short risk label of the Review starter.",
  ],
  starterReviewDetail: [
    "Review starter detail",
    "The safest way to try SyPi: it can never edit a file or run a command.",
    "Experience line of the Review starter.",
  ],
  starterPlanningLabel: ["Planning starter label", "Planning", "Name of the Planning starter."],
  starterPlanningSummary: [
    "Planning starter text",
    "Read the workspace and write plans and notes.",
    "Summary of the Planning starter.",
  ],
  starterPlanningRisk: [
    "Planning starter risk",
    "Notes only",
    "Short risk label of the Planning starter.",
  ],
  starterPlanningDetail: [
    "Planning starter detail",
    "Good for thinking a change through first; your code stays untouched.",
    "Experience line of the Planning starter.",
  ],
  starterName: [
    "Starter profile name",
    "{starter}",
    "Name of the profile a starter creates; {starter} is the starter's name.",
  ],
  starterCreated: [
    "Starter created text",
    "Created {name}",
    "Shown after a starter made its profile; {name} is it.",
  ],
  grantsTitle: ["Permissions title", "Permissions", "Heading of the permissions step."],
  grantsBody: [
    "Permissions text",
    "What the agent may do without asking, before you use it.",
    "Body of the permissions step.",
  ],
  grantsStarter: [
    "Starter line",
    "Starter {starter}",
    "Names the starter being offered; {starter} is its name.",
  ],
  grantsRequested: ["Requested heading", "Requested", "Heading over what the starter would allow."],
  grantsRisk: [
    "Risk line",
    "Risk: {risk}",
    "The runtime's risk text for the starter; {risk} is it.",
  ],
  grantsNone: [
    "Nothing allowed yet text",
    "Allowed now: nothing until you confirm.",
    "Says nothing is allowed yet.",
  ],
  grantsEffective: ["Effective heading", "Allowed now", "Heading over the permissions in effect."],
  grantsNoStarter: [
    "No starter offered text",
    "This starter asks for no permissions. Review them later in Profiles.",
    "Shown when no starter was chosen.",
  ],
  grantsSafeNote: [
    "Safe defaults text",
    "Safe by default: anything not listed here still asks you first, every time.",
    "Reassurance shown on the permissions step.",
  ],
  grantsGroupFiles: [
    "Files group",
    "Files in your workspace",
    "Heading of the file permissions on the permissions step.",
  ],
  grantsGroupFilesRead: [
    "Read files text",
    "It can look at files; it cannot change them.",
    "Plain sentence for read-only file permissions.",
  ],
  grantsGroupFilesWrite: [
    "Change files text",
    "It can read, create and edit files without asking each time.",
    "Plain sentence for file permissions that change files.",
  ],
  grantsGroupCommands: [
    "Commands group",
    "Commands",
    "Heading of the command permissions on the permissions step.",
  ],
  grantsGroupCommandsText: [
    "Commands text",
    "It can run these programs without asking each time.",
    "Plain sentence for command permissions.",
  ],
  grantsGroupTools: [
    "Tools group",
    "Plugins and connected tools",
    "Heading of the plugin and MCP permissions on the permissions step.",
  ],
  grantsGroupToolsText: [
    "Tools text",
    "It can use these tools without asking each time.",
    "Plain sentence for plugin and MCP permissions.",
  ],
  grantsSafeChip: ["Safe chip", "Safe", "Marks a permission that only reads."],
  grantsCareChip: ["Care chip", "Changes things", "Marks a permission that can change things."],
  grantsShowDetails: [
    "Show details button",
    "Show details",
    "Opens the exact rules behind the permissions.",
  ],
  grantsHideDetails: ["Hide details button", "Hide details", "Closes the exact rules."],
  grantsConfirm: ["Confirm starter button", "Allow these (c)", "Allows what the starter lists."],
  grantsConfirmed: [
    "Starter confirmed text",
    "Permissions allowed. Review or take them back in Profiles.",
    "Shown after confirming a starter.",
  ],
  importTitle: ["Import title", "Bring your settings", "Heading of the import step."],
  importBody: [
    "Import text",
    "Optional: pick what other tools left on this computer. You see what it would create before anything is written; MCP servers arrive disabled.",
    "Body of the import step.",
  ],
  importEverything: [
    "Import everything row",
    "Import everything from .codex and .claude",
    "First row of the import tree; picks every importable item of both folders.",
  ],
  importNoneFound: [
    "Nothing found text",
    "Nothing from other tools on this computer; go on to the next step.",
    "Shown when no importable file was found.",
  ],
  importLoadMore: [
    "Load more button",
    "Load more ({count})",
    "Ends a long folder of the import tree; {count} is how many are not shown yet.",
  ],
  importPickedChip: [
    "Picked chip",
    "{count} picked",
    "Chip beside the import step's title; {count} is how many items are picked.",
  ],
  importPicked: [
    "Picked mark",
    "\u2713",
    "Marks a picked item, or a folder whose items are all picked.",
  ],
  importUnpicked: ["Not picked mark", "\u25cb", "Marks an item that is not picked."],
  importSomePicked: [
    "Partly picked mark",
    "\u25ea",
    "Marks a folder with some of its items picked.",
  ],
  importBlocked: ["Blocked mark", "\u2298", "Marks an item that cannot be imported."],
  importOpen: ["Open folder mark", "\u25be", "Marks an open folder of the import tree."],
  importClosed: ["Closed folder mark", "\u25b8", "Marks a closed folder of the import tree."],
  importHints: [
    "Import key hints",
    "\u2191\u2193 move  \u2190\u2192 open  Space pick",
    "Hint line of the import step.",
  ],
  importPreviewHints: [
    "Import preview key hints",
    "Enter confirm  Esc cancel",
    "Hint line while an import preview waits for confirmation.",
  ],
  importProject: [
    "Project folder",
    "This project",
    "Names the project's own folder in the import tree.",
  ],
  importKindSkill: ["Skill kind", "skill", "Names a skill in the import tree."],
  importKindMcp: ["MCP kind", "MCP server", "Names an MCP server in the import tree."],
  importKindInstructions: [
    "Instructions kind",
    "instructions",
    "Names an instruction file in the import tree.",
  ],
  importPickFirst: [
    "Pick first text",
    "Pick at least one item to bring over: Space picks the highlighted row.",
    "Shown when Preview is pressed with nothing picked.",
  ],
  importPreview: [
    "Preview button",
    "Preview import",
    "Next on the import step once something is picked: reads it without creating anything.",
  ],
  importConfirm: [
    "Import confirm button",
    "Confirm import",
    "Creates the profile the preview describes.",
  ],
  importCancel: ["Import cancel button", "Cancel import", "Drops the preview."],
  importNothing: ["Preview note", "Nothing committed", "Says the preview created nothing."],
  importTaken: ["Taken heading", "Taken", "Heading over what the import takes."],
  importLeft: ["Left out heading", "Not imported", "Heading over what the import leaves out."],
  importSecrets: [
    "Credentials heading",
    "Credentials (never imported)",
    "Heading over credentials the file mentions.",
  ],
  importServers: [
    "Servers heading",
    "MCP servers (added disabled)",
    "Heading over the servers the import adds.",
  ],
  importDone: [
    "Imported text",
    "Imported {name}; its MCP servers stay disabled until you enable them.",
    "Shown after an import; {name} is the profile.",
  ],
  importCancelled: ["Import cancelled text", "Import cancelled", "Shown after dropping a preview."],
  importName: ["Imported profile name", "Imported", "Name of the profile an import creates."],
});

export const ONBOARDING_PROFILE_SETTINGS = labels.list;
export type OnboardingProfileText = ReturnType<typeof labels.read>;
export const onboardingProfileText = (
  get: <T>(definition: SettingDefinition<T>) => T,
): OnboardingProfileText => labels.read(get);

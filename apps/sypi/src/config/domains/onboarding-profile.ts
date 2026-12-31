import type { ReadSetting } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("onboarding", "Onboarding profile steps", {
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
    "Choose what the agent may do without asking. You can change it any time.",
    "Body of the permissions step.",
  ],
  grantsHints: [
    "Permissions hints",
    "↑↓ move  Space choose  Esc skip all",
    "Keys line of the permissions step.",
  ],
  grantsCustomize: [
    "Customize choice",
    "Customize",
    "Opens the tool switches on the permissions step.",
  ],
  grantsSandbox: [
    "Sandbox choice",
    "Run commands in a sandbox (can't write outside your project)",
    "Switch on the permissions step that turns the command sandbox on (runtime.sandbox auto) or off. Off until chosen.",
  ],
  grantsTrust: [
    "Folder question choice",
    "Ask before opening a folder for the first time",
    "Switch on the permissions step that turns the question about new folders (workspace.requireTrust) on or off. Off until chosen.",
  ],
  grantsCustomizeText: [
    "Customize text",
    "Switch single tools on or off; a tool that is off never runs.",
    "Line under Customize.",
  ],
  grantsFree: [
    "Runs without asking line",
    "Runs without asking: {list}",
    "What runs without a question; {list} names the tools and commands.",
  ],
  grantsAsks: [
    "Asks first line",
    "Asks first: {list}",
    "What still asks every time; {list} names the tools and commands.",
  ],
  grantsNever: ["Never runs line", "Never runs: {list}", "Tools switched off; {list} names them."],
  grantsNothing: ["Nothing word", "nothing", "Fills a line that lists nothing."],
  grantsInFolder: [
    "Tools in a folder",
    "{tools} in {path}",
    "Tools allowed in one folder only; {tools} and {path} are filled in.",
  ],
  grantsElsewhere: [
    "Tools elsewhere",
    "{tools} elsewhere",
    "The same tools outside that folder; {tools} is filled in.",
  ],
  grantsOtherCommands: ["Other commands", "other commands", "Commands no rule allows."],
  grantsRequested: [
    "Requested heading",
    "Requested",
    "Heading over the exact rules a preset asks for.",
  ],
  grantsRisk: [
    "Risk line",
    "Risk: {risk}",
    "The runtime's risk text for the preset; {risk} is it.",
  ],
  grantsEffective: ["Effective heading", "Allowed now", "Heading over the permissions in effect."],
  grantsNoStarter: [
    "No preset offered text",
    "Nothing runs without asking yet. The sandbox switch keeps commands from writing outside your project.",
    "Shown when no starter was chosen.",
  ],
  grantsShowDetails: [
    "Show details button",
    "Show details",
    "Opens the exact rules behind the permissions.",
  ],
  grantsShowDetailsKeyed: [
    "Show details button with its key",
    "Show details (d)",
    "Show details on a keyboard, naming the key that presses it.",
  ],
  grantsHideDetails: ["Hide details button", "Hide details", "Closes the exact rules."],
  grantsHideDetailsKeyed: [
    "Hide details button with its key",
    "Hide details (d)",
    "Hide details on a keyboard, naming the key that presses it.",
  ],
  grantsConfirm: ["Allow button", "Allow these", "Allows what the chosen preset lists."],
  grantsConfirmKeyed: [
    "Allow button with its key",
    "Allow these (c)",
    "Allow these on a keyboard, naming the key that presses it.",
  ],
  grantsConfirmed: [
    "Allowed text",
    "{starter} allowed. Change or take it back in Profiles.",
    "Shown after Allow these; {starter} is the preset.",
  ],
  importTitle: ["Import title", "Bring your settings", "Heading of the import step."],
  importBody: [
    "Import text",
    "Optional. Pick what other tools left on this computer. You see what it would create before anything is written, and MCP servers arrive switched off. Past conversations come in later, from the session library: its Import button takes a session file.",
    "Body of the import step.",
  ],
  importEverything: [
    "Import everything row",
    "Import everything from .codex and .claude",
    "First row of the import tree; picks every importable item of both folders.",
  ],
  importScanning: [
    "Looking for settings text",
    "Looking for settings on this computer…",
    "Shown while the import step reads what other tools left.",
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
    "\u2191\u2193\u2190\u2192 browse  Space pick  Esc skip all",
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
    "Imported into the profile “{name}”, which is now active. Its MCP servers stay disabled until you enable them.",
    "Shown after an import; {name} is the profile.",
  ],
  importCancelled: ["Import cancelled text", "Import cancelled", "Shown after dropping a preview."],
  importSkillsAdded: [
    "Imported skills",
    "Skills added: {skills}. Type $ and a skill's name to use one.",
    "Shown after an import that brought skills; {skills} are their names.",
  ],
  importSkillsKept: [
    "Skills already there",
    "Not replaced, you already have them: {skills}.",
    "Shown after an import; {skills} already existed and were left as they were.",
  ],
  importName: ["Imported profile name", "Imported", "Name of the profile an import creates."],
});

export const ONBOARDING_PROFILE_SETTINGS = labels.list;
export type OnboardingProfileText = ReturnType<typeof labels.read>;
export const onboardingProfileText = (get: ReadSetting): OnboardingProfileText => labels.read(get);

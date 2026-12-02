import { intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("profileEditor", "Profiles", "Profile editor", {
  tabRuntime: ["Runtime tab", "Profiles", "Label of the tab that edits the runtime's profiles."],
  tabClient: [
    "Client tab",
    "Client settings",
    "Label of the tab that shows how client settings inherit between profiles.",
  ],
  noProfiles: ["No profiles text", "The runtime holds no profiles.", "Shown with no profile."],
  activeMark: ["Active marker", "in use", "Marks the profile the runtime serves."],
  dirtyMark: ["Unsaved marker", "unsaved", "Marks a profile with edits that are not saved."],
  newLabel: ["New button", "New profile", "Starts creating a profile with default settings."],
  copyLabel: [
    "Copy button",
    "Copy",
    "Starts copying the selected profile, unsaved edits included.",
  ],
  saveLabel: ["Save button", "Save", "Saves the selected profile's draft."],
  discardLabel: ["Discard button", "Discard edits", "Drops the selected profile's unsaved edits."],
  deleteLabel: ["Delete button", "Delete", "Deletes the selected profile after one confirmation."],
  confirmDelete: [
    "Delete confirmation",
    "Delete {name}? Press delete again to confirm, any other key to keep it.",
    "Asks before deleting; {name} is the profile.",
  ],
  useLabel: ["Use button", "Use", "Makes the selected profile the one the runtime serves."],
  exportLabel: [
    "Export button",
    "Portable export preview",
    "Opens what a portable copy would hold.",
  ],
  importLabel: [
    "Import button",
    "Import file",
    "Starts importing an outside file as a new profile.",
  ],
  scanLabel: [
    "Scan button",
    "Find other tools",
    "Looks for other tools' MCP servers, instructions and skills on this machine.",
  ],
  noSources: [
    "Nothing found text",
    "No other tool's MCP servers, instructions or skills were found here.",
    "Shown when the scan finds no other tool's files.",
  ],
  noneChosen: [
    "Nothing chosen text",
    "Check at least one item to import.",
    "Shown when importing with no item checked.",
  ],
  sourcesImported: [
    "Scan imported notice",
    "Created {name}; nothing is turned on, MCP servers are disabled and the running profile is unchanged",
    "Shown after importing found items; {name} is the new profile.",
  ],
  closeLabel: ["Close button", "Close", "Leaves the Profiles page."],
  rowName: ["Name row", "Name", "Label of the profile's name."],
  rowInstructions: ["Instructions row", "Instructions", "Label of the profile's instructions."],
  rowSkills: ["Skills row", "Skills", "Label of the profile's selected skills."],
  rowProvider: ["Provider row", "Model", "Label of the account and model the profile selects."],
  rowAuth: [
    "Accounts row",
    "Accounts",
    "Label of where the profile's account references come from.",
  ],
  rowPlugins: [
    "Plugins row",
    "Plugin settings",
    "Label of where the profile's plugin settings come from.",
  ],
  rowPackage: [
    "Package row",
    "Package {id}",
    "Label of one package's settings; {id} is the package.",
  ],
  rowCompaction: ["Compaction row", "Compaction", "Label of how the context is compacted."],
  rowWarning: ["Warning row", "Warn at (%)", "Label of the context size that warns."],
  rowBoundary: ["Boundary row", "Compact at", "Label of when a compaction starts."],
  rowMethod: ["Method row", "Compaction method", "Label of how a compaction shortens the context."],
  rowSummary: ["Summary row", "Summary prompt", "Label of the prompt that steers a summary."],
  rowTurnBudget: [
    "Turn budget row",
    "Requests per turn (0 = no limit)",
    "Label of how many model requests one turn may make before it offers Continue.",
  ],
  rowChildBudget: [
    "Subagent budget row",
    "Requests per subagent (0 = no limit)",
    "Label of how many model requests one subagent turn may make.",
  ],
  rowContinuations: [
    "Continuations row",
    "Plugin continuations per turn (0 = never)",
    "Label of how many times a plugin may keep one turn going when it is about to finish.",
  ],
  rowRuleFile: [
    "Rule file row",
    "Read {name}",
    "Label of the row that turns one workspace rule file source on or off; {name} is the file or folder (AGENTS.md, CLAUDE.md, GEMINI.md, .cursor/rules, .cursorrules, .windsurfrules, .github/copilot-instructions.md, .clinerules). All off reads none.",
  ],
  on: ["On marker", "on", "Shown for a rule file source that is read."],
  off: ["Off marker", "off", "Shown for a rule file source that is not read."],
  rowGrants: ["Grants row", "Permissions", "Label of the row that opens the profile's grants."],
  rowGrantsValue: ["Grants value", "review effective grants", "Text of the grants row."],
  rowTransfer: ["Transfer row", "Portable copy", "Label of the row for export and import."],
  rowTransferValue: ["Transfer value", "export preview, import file", "Text of the transfer row."],
  noBindings: [
    "No models text",
    "No model is available to choose.",
    "Shown when the model row has nothing to choose.",
  ],
  unknownProfile: [
    "Unknown profile text",
    "No profile named {name}.",
    "Shown when a section is told to follow a profile that does not exist.",
  ],
  ambiguousProfile: [
    "Ambiguous profile text",
    "{name} names more than one profile; use its id.",
    "Shown when a section is told to follow a name that two profiles share.",
  ],
  noneSelected: ["Nothing text", "none", "Shown for a value that is empty."],
  linkOwn: ["Own marker", "own", "A section that holds its own values."],
  linkFollow: [
    "Follow marker",
    "follows {from}",
    "A section that tracks another profile; {from} is its id.",
  ],
  linkSnapshot: [
    "Copy marker",
    "kept copy",
    "A section that holds a copy of another profile's values.",
  ],
  followPlaceholder: [
    "Follow hint",
    "id of the profile to follow",
    "Hint in the field that names the profile a section follows.",
  ],
  namePlaceholder: ["Name hint", "new name", "Hint in the field that renames a profile."],
  newPlaceholder: [
    "New hint",
    "name of the new profile",
    "Hint in the field that names a new profile.",
  ],
  startHeading: [
    "Starter heading",
    "Start from",
    "Heading over the starters offered when a profile is created.",
  ],
  startBlank: [
    "Blank starter",
    "Blank  \u00b7  Ask first  \u00b7  Nothing is allowed until you approve it. For people who know what they want.",
    "The starter that grants nothing.",
  ],
  startReview: [
    "Review starter",
    "Review  \u00b7  Read-only  \u00b7  Reads the workspace and never changes it. A safe first look at a project.",
    "The read-only starter.",
  ],
  startPlanning: [
    "Planning starter",
    "Planning  \u00b7  No file access  \u00b7  Writes plans and notes only; nothing in the workspace is read or changed.",
    "The planning starter.",
  ],
  startGeneral: [
    "General starter",
    "General  \u00b7  Reads, edits src/ after you approve  \u00b7  Everyday coding. No commands, network or plugins. For experienced users.",
    "The everyday starter.",
  ],
  startHint: [
    "Starter hint",
    "\u2191\u2193 choose a starter  Enter create  Esc cancel",
    "Hint under the starters.",
  ],
  starterGrantHeading: [
    "Starter grant heading",
    "{starter} would be allowed to",
    "Heading over what a new starter profile asks for; {starter} is its name.",
  ],
  starterGrantNone: [
    "Starter grant none",
    "Nothing in the workspace. No permission is granted.",
    "Shown when a starter asks for no permission.",
  ],
  starterGrantLabel: ["Grant button", "Grant these", "Confirms the starter's permissions."],
  starterSkipLabel: ["Skip button", "Not now", "Keeps the new profile without granting anything."],
  starterKept: [
    "Starter skipped",
    "{name} was created with nothing granted.",
    "Shown when the starter's permissions were not granted; {name} is the profile.",
  ],
  starterGranted: [
    "Starter granted",
    "Granted to {name}.",
    "Shown after the starter's permissions were granted; {name} is the profile.",
  ],
  copyPlaceholder: ["Copy hint", "name of the copy", "Hint in the field that names a copy."],
  instructionsPlaceholder: [
    "Instructions hint",
    "instructions for this profile",
    "Hint in the field that edits instructions.",
  ],
  skillsPlaceholder: [
    "Skills hint",
    "skill names, separated by commas",
    "Hint in the field that edits the selected skills.",
  ],
  valuePlaceholder: ["Value hint", "new value", "Hint in the field that edits a setting."],
  packagePlaceholder: [
    "Package hint",
    "settings as JSON",
    "Hint in the field that edits a package's settings.",
  ],
  importPlaceholder: [
    "Import hint",
    "path of an instruction file, MCP settings file or skills folder",
    "Hint in the field that names the file to import.",
  ],
  hints: [
    "Key hints",
    "\u2191\u2193 move  Tab rows  Enter use or edit  f follow  z freeze  d detach  s save  x discard  n new  c copy  Del delete  e export  i import  o find tools  v client settings  Esc close",
    "Hint line of the Profiles page.",
  ],
  saved: ["Saved notice", "Saved {name}", "Shown after saving; {name} is the profile."],
  discarded: [
    "Discarded notice",
    "Dropped the unsaved edits of {name}",
    "Shown after discarding; {name} is the profile.",
  ],
  created: [
    "Created notice",
    "Created {name}; edits stay a draft until you save",
    "Shown after creating; {name} is the profile.",
  ],
  copied: [
    "Copied notice",
    "Copied into {name}",
    "Shown after copying; {name} is the new profile.",
  ],
  activated: ["Use notice", "Now using {name}", "Shown after switching; {name} is the profile."],
  deleted: ["Deleted notice", "Deleted {name}", "Shown after deleting; {name} is the profile."],
  conflict: [
    "Conflict text",
    "Not saved: {reason}",
    "Shown when saving is refused because the profile moved on; {reason} is the runtime's reason.",
  ],
  refused: [
    "Refusal text",
    "{reason}",
    "Shown when the runtime refuses an edit; {reason} is its words.",
  ],
  exportTitle: ["Export title", "Portable export preview", "Heading of the export preview."],
  omittedLayout: [
    "Omitted layout text",
    "Private sidebar layout omitted from portable profile v1",
    "Shown when the export leaves out a private sidebar layout.",
  ],
  noOmission: [
    "No omission text",
    "No private sidebar layout to omit",
    "Shown when the export leaves out no private field.",
  ],
  reviewLabel: [
    "Review button",
    "Review export document",
    "Shows the document once the warnings were read.",
  ],
  closePreview: [
    "Close preview button",
    "Close export preview",
    "Closes an export or import preview.",
  ],
  warnMissingFollow: [
    "Missing source warning",
    "A followed profile is unavailable. The portable copy uses the resolved fallback settings.",
    "Warning when a followed profile is gone.",
  ],
  warnAuth: [
    "Accounts warning",
    "Provider and account bindings are not copied. Choose them separately after import.",
    "Warning about accounts.",
  ],
  warnUnsafe: [
    "Unsafe instructions warning",
    "Instructions were omitted because they contain a known secret or private path. The exported instruction text is empty.",
    "Warning about instructions that held a secret or a private path.",
  ],
  warnSkills: [
    "Skills warning",
    "Skills need rebinding after import; selected names do not install or enable Skills.",
    "Warning about skills.",
  ],
  warnPlugins: [
    "Dependencies warning",
    "Plugin and MCP dependencies are not included in the portable profile. Review and configure them separately.",
    "Warning about plugin and MCP dependencies.",
  ],
  warnPermissions: [
    "Permissions warning",
    "Permissions and approval authority are not copied. Review and grant permissions separately.",
    "Warning about permissions.",
  ],
  importTitle: ["Import title", "External configuration preview", "Heading of the import preview."],
  nothingCommitted: ["Preview note", "Nothing committed", "Says the preview created nothing."],
  mappedHeading: ["Taken heading", "Taken", "Heading over what the import takes."],
  unsupportedHeading: ["Left heading", "Not imported", "Heading over what the import leaves out."],
  secretsHeading: [
    "Secrets heading",
    "Credentials (never imported)",
    "Heading over credentials the file mentions.",
  ],
  serversHeading: [
    "Servers heading",
    "MCP servers (added disabled)",
    "Heading over the MCP servers the import adds.",
  ],
  confirmImport: [
    "Confirm import button",
    "Confirm import",
    "Creates the profile the preview describes.",
  ],
  cancelImport: ["Cancel import button", "Cancel import", "Drops the preview."],
  importCancelled: [
    "Cancelled notice",
    "Import cancelled",
    "Shown after dropping an import preview.",
  ],
  imported: [
    "Imported notice",
    "Imported {name}; MCP servers stay disabled until you enable them",
    "Shown after an import; {name} is the profile.",
  ],
});

const profileEditorImportName = textSetting({
  id: "profileEditor.importName",
  default: "Imported",
  description: "Name of the profile an import creates.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Imported profile name" },
});
const profileEditorRows = textSetting({
  id: "profileEditor.rows",
  default: "name,instructions,skills,provider,accounts,plugins,packages,context,grants,transfer",
  empty: true,
  pattern:
    /^\s*(name|instructions|skills|provider|accounts|plugins|packages|context|grants|transfer)(\s*,\s*(name|instructions|skills|provider|accounts|plugins|packages|context|grants|transfer))*\s*$|^\s*$/u,
  expect:
    "a comma-separated list of rows: name, instructions, skills, provider, accounts, plugins, packages, context, grants, transfer",
  description: "Rows the selected profile shows, in order.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Rows" },
});
const profileEditorInstructionLines = intSetting({
  id: "profileEditor.instructionLines",
  default: 3,
  min: 1,
  max: 50,
  description: "Lines of the instructions shown in their row.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Instruction lines" },
});
const profileEditorRevealLimit = intSetting({
  id: "profileEditor.listLimit",
  default: 12,
  min: 1,
  max: 200,
  description: 'Most items of a list (skills, warnings, mapped settings) shown before "and more".',
  ui: { tab: "Profiles", group: "Profile editor", label: "List length" },
});

const profileEditorVisibleRows = intSetting({
  id: "profileEditor.visibleRows",
  default: 40,
  min: 3,
  max: 100,
  description:
    "Most rows of the selected profile shown at once (fewer when the screen is shorter); the list scrolls with the selected row.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Visible rows" },
});

const profileEditorLabelWidth = intSetting({
  id: "profileEditor.labelWidth",
  default: 32,
  min: 4,
  max: 60,
  description: "Width, in columns, of the label column of the selected profile's rows.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Label column width" },
});

export const PROFILE_EDITOR_SETTINGS = [
  ...labels.list,
  profileEditorImportName,
  profileEditorRows,
  profileEditorInstructionLines,
  profileEditorRevealLimit,
  profileEditorVisibleRows,
  profileEditorLabelWidth,
] as const;

export type ProfileEditorConfig = ReturnType<typeof labels.read> & {
  readonly importName: string;
  readonly rows: readonly string[];
  readonly instructionLines: number;
  readonly listLimit: number;
  readonly visibleRows: number;
  readonly labelWidth: number;
};

export function profileEditorConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ProfileEditorConfig {
  return {
    ...labels.read(get),
    importName: get(profileEditorImportName),
    rows: get(profileEditorRows)
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== ""),
    instructionLines: get(profileEditorInstructionLines),
    listLimit: get(profileEditorRevealLimit),
    visibleRows: get(profileEditorVisibleRows),
    labelWidth: get(profileEditorLabelWidth),
  };
}

import { intSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("importSheet", "Profiles", "Import sheet", {
  title: [
    "Sheet title",
    "Found in other tools",
    "Heading of the sheet that lists other tools' files.",
  ],
  safety: [
    "Safety note",
    "Nothing is turned on: MCP servers import disabled, text becomes an independent copy and the running profile stays.",
    "Says what importing from other tools does not do.",
  ],
  keys: [
    "Sheet key hints",
    "\u2191\u2193\u2190\u2192 browse  Space check  Enter import checked  Esc cancel",
    "Hint line of the sheet.",
  ],
  checkedMark: ["Checked mark", "☑", "Marks an item that will be imported."],
  uncheckedMark: ["Unchecked mark", "☐", "Marks an item that will not be imported."],
  blockedMark: ["Blocked mark", "⊘", "Marks an item that cannot be imported."],
  somePickedMark: [
    "Partly checked mark",
    "\u25ea",
    "Marks a folder with some of its items checked.",
  ],
  openMark: ["Open folder mark", "\u25be", "Marks an open folder of the sheet's tree."],
  closedMark: ["Closed folder mark", "\u25b8", "Marks a closed folder of the sheet's tree."],
  everything: [
    "Everything row",
    "Everything from .codex and .claude",
    "First row of the tree; checks every importable item of both folders.",
  ],
  project: ["Project folder", "This project", "Names the project's own folder in the tree."],
  loadMore: [
    "Load more button",
    "Load more ({count})",
    "Ends a long folder of the tree; {count} is how many are not shown yet.",
  ],
  addedMark: ["Added line mark", "+", "Starts each line a copy would add."],
  kindMcp: ["MCP kind", "MCP server", "Names an MCP server item."],
  kindInstructions: [
    "Instructions kind",
    "instructions",
    "Names an instruction or rule file item.",
  ],
  kindSkill: ["Skill kind", "skill", "Names a skill item."],
  previewHeading: [
    "Preview heading",
    "Would add",
    "Heading over the lines the highlighted item would add.",
  ],
  blockedHeading: ["Blocked heading", "Cannot import", "Heading over why an item is blocked."],
  chosenCount: [
    "Chosen count",
    "{count} chosen",
    "Counts the checked items; {count} is the number.",
  ],
  moreLines: [
    "More lines text",
    "\u2026 {count} more lines",
    "Says how many preview lines are cut.",
  ],
  importLabel: ["Import button", "Import checked", "Creates a profile from the checked items."],
  cancelLabel: ["Cancel button", "Cancel", "Closes the sheet and imports nothing."],
});

const importSheetPreviewLines = intSetting({
  id: "importSheet.previewLines",
  default: 8,
  min: 1,
  max: 100,
  description: "Lines of the highlighted item's preview the sheet shows.",
  ui: { tab: "Profiles", group: "Import sheet", label: "Preview lines" },
});

const importSheetFolderRows = intSetting({
  id: "importSheet.folderRows",
  default: 8,
  min: 3,
  max: 40,
  description: "Most entries a folder of the sheet's tree lists before its Load more button.",
  ui: { tab: "Profiles", group: "Import sheet", label: "Entries per folder" },
});

export const IMPORT_SHEET_SETTINGS = [
  ...labels.list,
  importSheetPreviewLines,
  importSheetFolderRows,
] as const;

export type ImportSheetConfig = ReturnType<typeof labels.read> & {
  readonly previewLines: number;
  readonly folderRows: number;
};

export function importSheetConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ImportSheetConfig {
  return {
    ...labels.read(get),
    previewLines: get(importSheetPreviewLines),
    folderRows: get(importSheetFolderRows),
  };
}

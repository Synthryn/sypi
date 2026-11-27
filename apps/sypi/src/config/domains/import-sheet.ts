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
    "\u2191\u2193 move  Space check  Enter import checked  Esc cancel",
    "Hint line of the sheet.",
  ],
  checkedMark: ["Checked mark", "[x]", "Marks an item that will be imported."],
  uncheckedMark: ["Unchecked mark", "[ ]", "Marks an item that will not be imported."],
  blockedMark: ["Blocked mark", "[-]", "Marks an item that cannot be imported."],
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

export const importSheetPreviewLines = intSetting({
  id: "importSheet.previewLines",
  default: 8,
  min: 1,
  max: 100,
  description: "Lines of the highlighted item's preview the sheet shows.",
  ui: { tab: "Profiles", group: "Import sheet", label: "Preview lines" },
});

export const IMPORT_SHEET_SETTINGS = [...labels.list, importSheetPreviewLines] as const;

export type ImportSheetConfig = ReturnType<typeof labels.read> & {
  readonly previewLines: number;
};

export function importSheetConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ImportSheetConfig {
  return { ...labels.read(get), previewLines: get(importSheetPreviewLines) };
}

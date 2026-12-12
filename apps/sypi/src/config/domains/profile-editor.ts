import { intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { profileEditorContextLabels as contextLabels } from "./profile-editor-context-labels.ts";
import { profileEditorLabels as labels } from "./profile-editor-labels.ts";
import { profileEditorPruneLabels as pruneLabels } from "./profile-editor-prune-labels.ts";

const profileEditorImportName = textSetting({
  id: "profileEditor.importName",
  default: "Imported",
  description: "Name of the profile an import creates.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Imported profile name" },
});
const profileEditorRenamedNote = textSetting({
  id: "profileEditor.renamedNote",
  default: ' (its unsaved rename to "{pending}" goes with it)',
  description:
    "Added to the delete question when the profile has an unsaved rename; {pending} is the new name.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Unsaved rename note" },
});
const ROW_NAMES =
  "name|instructions|skills|provider|accounts|plugins|packages|context|permissions|grants|transfer";
const rowsText = textSetting({
  id: "profileEditor.rows",
  default:
    "name,instructions,skills,provider,accounts,plugins,packages,context,permissions,transfer",
  empty: true,
  pattern: new RegExp(`^\\s*(${ROW_NAMES})(\\s*,\\s*(${ROW_NAMES}))*\\s*$|^\\s*$`, "u"),
  expect:
    "a comma-separated list of rows: name, instructions, skills, provider, accounts, plugins, packages, context, permissions, transfer",
  description: "Rows the selected profile shows, in order.",
  ui: { tab: "Profiles", group: "Profile editor", label: "Rows" },
});
/** Configs saved before the rename say `grants`; it loads, and is written back, as `permissions`. */
const profileEditorRows: SettingDefinition<string> = {
  ...rowsText,
  parse: (value) => {
    const checked = rowsText.parse(value);
    return "error" in checked
      ? checked
      : { value: checked.value.replace(/\bgrants\b/gu, "permissions") };
  },
};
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
  description:
    "Most items of a list (skills, warnings, mapped settings) shown at once; Load more shows as many again.",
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
  ...contextLabels.list,
  ...pruneLabels.list,
  profileEditorImportName,
  profileEditorRenamedNote,
  profileEditorRows,
  profileEditorInstructionLines,
  profileEditorRevealLimit,
  profileEditorVisibleRows,
  profileEditorLabelWidth,
] as const;

export type ProfileEditorConfig = ReturnType<typeof labels.read> &
  ReturnType<typeof contextLabels.read> &
  ReturnType<typeof pruneLabels.read> & {
    readonly importName: string;
    readonly renamedNote: string;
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
    ...contextLabels.read(get),
    ...pruneLabels.read(get),
    importName: get(profileEditorImportName),
    renamedNote: get(profileEditorRenamedNote),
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

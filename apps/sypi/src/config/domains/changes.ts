import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const CHANGES_TEXT = textTable(
  "changes",
  { tab: "Interface", group: "Changed files" },
  {
    segment: [
      "{files} files +{added} -{removed}",
      "Status line text",
      "Status line segment over the files the agent changed; {files}, {added} and {removed}. Empty hides it.",
    ],
    title: [
      "Changes {files}",
      "Sidebar title",
      "Heading of the sidebar module; {files}, {added} and {removed}.",
    ],
    row: [
      "{path} +{added} -{removed}",
      "Row text",
      "One changed file in the sidebar module; {path}, {added} and {removed}.",
    ],
    more: ["+{n} more files", "More text", "Shown when more files changed than the module lists."],
  },
);

export const changesInSidebar = boolSetting({
  id: "changes.inSidebar",
  default: true,
  description: "List the changed files in the right sidebar while there are some and it shows.",
  ui: { tab: "Appearance", group: "Changed files", label: "Changed files in the sidebar" },
});
export const changesMaxRows = intSetting({
  id: "changes.maxRows",
  default: 12,
  min: 1,
  max: 200,
  description: "Most changed files the sidebar module lists; the rest are counted.",
  ui: { tab: "Appearance", group: "Changed files", label: "Most files listed" },
});

export const CHANGES_SETTINGS = [...Object.values(CHANGES_TEXT), changesInSidebar, changesMaxRows];

export type ChangesConfig = TextValues<typeof CHANGES_TEXT> & {
  readonly inSidebar: boolean;
  readonly maxRows: number;
};

export function changesConfig(get: <T>(definition: SettingDefinition<T>) => T): ChangesConfig {
  return {
    ...textValues(CHANGES_TEXT, get),
    inSidebar: get(changesInSidebar),
    maxRows: get(changesMaxRows),
  };
}

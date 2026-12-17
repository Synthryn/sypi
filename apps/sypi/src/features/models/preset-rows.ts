import type { PaletteItem } from "../palette/results.ts";
import { PRESET_NAME, type ModelPresetsConfig } from "../../config/domains/model-presets.ts";
import { fill } from "../../text/template.ts";
import { searchItems } from "./search.ts";

/** Ids of the preset rows: `preset:<name>` switches, `save:`, `delete:` change what is kept. */
export const PRESET_ROW = { use: "preset:", save: "save:", remove: "delete:" } as const;

/** The saved presets that match what is typed. */
export function presetItems(presets: ModelPresetsConfig, query: string): readonly PaletteItem[] {
  const items: PaletteItem[] = Object.entries(presets.presets).map(([name, preset]) => ({
    id: `${PRESET_ROW.use}${name}`,
    icon: "mode",
    current: false,
    label: name,
    description: preset.effort === "" ? preset.label : `${preset.label} \u00b7 ${preset.effort}`,
    keywords: `${preset.model} ${preset.label}`,
  }));
  return searchItems(items, query);
}

/** The rows that change what is kept: they come last, so Enter on a typed word still picks what matches it first. */
export function presetKeepItems(
  presets: ModelPresetsConfig,
  query: string,
): readonly PaletteItem[] {
  const typed = query.trim();
  const found = typed.toLowerCase();
  if (!PRESET_NAME.test(typed)) return [];
  const exists = Object.keys(presets.presets).includes(typed);
  return [
    {
      id: `${PRESET_ROW.save}${typed}`,
      icon: "success",
      label: fill(exists ? presets.updateLabel : presets.saveLabel, { name: typed }),
      keywords: found,
    },
    ...(exists
      ? [
          {
            id: `${PRESET_ROW.remove}${typed}`,
            icon: "close",
            label: fill(presets.deleteLabel, { name: typed }),
            keywords: found,
          } satisfies PaletteItem,
        ]
      : []),
  ];
}

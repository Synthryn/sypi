import { intSetting, type SettingDefinition } from "../registry.ts";

const size = (
  key: string,
  label: string,
  def: number,
  min: number,
  max: number,
  description: string,
) =>
  intSetting({
    id: `minimal.${key}`,
    default: def,
    min,
    max,
    description,
    ui: { tab: "Appearance", group: "Minimal layout", label },
  });

const paletteWidth = size(
  "paletteWidth",
  "Palette width",
  67,
  30,
  200,
  "Columns wide the command palette is in the minimal layout, as far as the window allows.",
);
const paletteRows = size(
  "paletteRows",
  "Palette height",
  22,
  10,
  60,
  "Rows the command palette is tall in the minimal layout, as far as the window allows.",
);
const paletteTop = size(
  "paletteTop",
  "Palette distance from the top (%)",
  26,
  0,
  60,
  "Percent of the window's height between its top edge and the command palette in the minimal layout.",
);
const pickerWidth = size(
  "pickerWidth",
  "Model picker width",
  71,
  40,
  240,
  "Width of the model picker in cells in the minimal layout.",
);
const pickerRows = size(
  "pickerRows",
  "Model picker rows",
  25,
  8,
  60,
  "Rows of the model picker's body in the minimal layout, as far as the window allows.",
);

export const MINIMAL_OVERLAY_SETTINGS = [
  paletteWidth,
  paletteRows,
  paletteTop,
  pickerWidth,
  pickerRows,
] as const;

export interface MinimalOverlaysConfig {
  readonly paletteWidth: number;
  readonly paletteRows: number;
  readonly paletteTop: number;
  readonly pickerWidth: number;
  readonly pickerRows: number;
}

export function minimalOverlaysConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): MinimalOverlaysConfig {
  return {
    paletteWidth: get(paletteWidth),
    paletteRows: get(paletteRows),
    paletteTop: get(paletteTop),
    pickerWidth: get(pickerWidth),
    pickerRows: get(pickerRows),
  };
}

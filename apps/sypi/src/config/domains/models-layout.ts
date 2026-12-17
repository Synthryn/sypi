import { intSetting } from "../registry.ts";

const pickerSize = (
  key: string,
  label: string,
  def: number,
  min: number,
  max: number,
  description: string,
) =>
  intSetting({
    id: `models.${key}`,
    default: def,
    min,
    max,
    description,
    ui: { tab: "Appearance", group: "Models", label },
  });
export const modelsPickerWidth = pickerSize(
  "pickerWidth",
  "Picker width",
  75,
  40,
  240,
  "Width of the model picker in cells; wide enough for a model's name and badges on one line.",
);
export const modelsPickerRows = pickerSize(
  "pickerRows",
  "Picker rows",
  25,
  8,
  60,
  "Rows of the model picker's body, as far as the window allows; the list scrolls inside it.",
);
export const modelsDetailsWidth = pickerSize(
  "detailsWidth",
  "Details width",
  56,
  12,
  120,
  "Width of the details column of the model picker in cells; longer details are cut.",
);

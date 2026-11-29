import { choiceSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Brand mark", label });

export const gemMark = choiceSetting({
  id: "gem.mark",
  default: "gem",
  options: ["gem", "none", "glyph", "image"] as const,
  description:
    "The mark drawn in the header, on the landing, in onboarding and in empty states: the brand gem, nothing, your own glyph text (gem.glyph) or a picture of your own (gem.image).",
  ui: ui("Brand mark"),
});

export const gemRows = intSetting({
  id: "gem.rows",
  default: 2,
  min: 1,
  max: 24,
  description: "Height of the header mark in terminal rows; larger places use their own size.",
  ui: ui("Mark height"),
});

export const gemGlyph = textSetting({
  id: "gem.glyph",
  default: "",
  empty: true,
  description:
    "Glyph text of the mark when it is `glyph`; with the gem, what the cell route shows. Empty uses the theme's gem icon.",
  ui: ui("Mark glyph"),
});

export const gemImage = textSetting({
  id: "gem.image",
  default: "",
  empty: true,
  description:
    "Path of a PNG or JPEG for the mark when it is `image`; the cell route shows the glyph.",
  ui: ui("Mark image path"),
});

export const gemSeam = textSetting({
  id: "gem.seam",
  default: "",
  empty: true,
  pattern: /^#[0-9a-f]{6}$/iu,
  expect: "#rrggbb or empty",
  description: "Seam colour between gem facets, #rrggbb; empty keeps the brand paper colour.",
  ui: ui("Gem seam colour"),
});

export const GEM_SETTINGS = [gemMark, gemRows, gemGlyph, gemImage, gemSeam] as const;

export interface GemConfig {
  readonly mark: "gem" | "none" | "glyph" | "image";
  readonly rows: number;
  readonly glyph: string;
  readonly image: string;
  readonly seam: string;
}

export function gemConfig(get: <T>(definition: SettingDefinition<T>) => T): GemConfig {
  return {
    mark: get(gemMark),
    rows: get(gemRows),
    glyph: get(gemGlyph),
    image: get(gemImage),
    seam: get(gemSeam),
  };
}

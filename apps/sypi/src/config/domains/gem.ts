import { boolSetting, intSetting, textSetting } from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Gem", label });

export const gemEnabled = boolSetting({
  id: "gem.enabled",
  default: true,
  description: "Show the brand gem in the header.",
  ui: ui("Show gem"),
});

export const gemRows = intSetting({
  id: "gem.rows",
  default: 5,
  min: 1,
  max: 24,
  description: "Height of the drawn gem in terminal rows (graphics route).",
  ui: ui("Gem height"),
});

export const gemGlyph = textSetting({
  id: "gem.glyph",
  default: "",
  empty: true,
  description: "What the cell route shows instead of the gem; empty uses the theme's gem icon.",
  ui: ui("Gem glyph"),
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

import type { ThemeSpec } from "../tokens.ts";
import { paletteThemes } from "./palettes.ts";

/** Synthryn Dark and Paper author every appearance role and are the tokens of DESIGN.md (plan 6.1); the rest derive the rest.
 * Every theme keeps canvas, surface and raised at least `MINIMUM_LAYER_STEP` apart in luminance. */
const CORE_THEMES: readonly ThemeSpec[] = [
  {
    id: "synthryn",
    name: "Synthryn Dark",
    scheme: "dark",
    colors: {
      canvas: "#131316",
      surface: "#222227",
      raised: "#2f2f35",
      overlay: "#3a3a41",
      ink: "#ececf0",
      subtle: "#aaaab4",
      border: "#ffffff17",
      accent: "#f16a46",
      onAccent: "#111111",
      selected: "#523a38",
      focus: "#a6a0f5",
      mist: "#ffffff0d",
      scrim: "#00000047",
      success: "#43ba54",
      warning: "#d39b26",
      danger: "#fa827c",
      info: "#5ba8ff",
      successSoft: "#27372d",
      warningSoft: "#3b3327",
      dangerSoft: "#402f33",
      infoSoft: "#2a3545",
    },
  },
  {
    id: "paper",
    name: "Synthryn Paper",
    extends: "synthryn",
    scheme: "light",
    colors: {
      canvas: "#e1dacc",
      surface: "#f0eadf",
      raised: "#ffffff",
      overlay: "#ffffff",
      ink: "#1d1b18",
      subtle: "#5e584f",
      border: "#1d1b181a",
      accent: "#a23f26",
      onAccent: "#ffffff",
      selected: "#eac8bf",
      focus: "#6659b8",
      mist: "#1d1b180d",
      scrim: "#1d1b1826",
      success: "#24692d",
      warning: "#785714",
      danger: "#a23530",
      info: "#325e91",
      successSoft: "#d3d8c6",
      warningSoft: "#dfd5c3",
      dangerSoft: "#e5d1c7",
      infoSoft: "#d5d6d4",
    },
  },
  {
    id: "midnight",
    name: "Midnight",
    colors: { canvas: "#191b22", surface: "#242832", accent: "#625ac5", focus: "#a6afbe" },
  },
  {
    id: "mono",
    name: "Monochrome",
    colors: { canvas: "#151515", surface: "#252525", accent: "#dedede", focus: "#bfbfbf" },
  },
  {
    id: "forest",
    name: "Forest",
    colors: { canvas: "#18211d", surface: "#212e26", accent: "#d4a06b", focus: "#a9cc9f" },
  },
  {
    id: "ember",
    name: "Ember",
    colors: { canvas: "#211b19", surface: "#2f2723", accent: "#efa77a", focus: "#dfb597" },
  },
  {
    id: "slate",
    name: "Slate",
    colors: { canvas: "#161c24", surface: "#202b37", accent: "#82b9c9", focus: "#b4c8e3" },
  },
];

export const DEFAULT_THEME_ID = "synthryn";

let all: readonly ThemeSpec[] | undefined;

/** The 37 dark and 31 light built-in themes; the palettes beyond the core parse on first use. */
export function builtinThemes(): readonly ThemeSpec[] {
  all ??= [...CORE_THEMES, ...paletteThemes()];
  return all;
}

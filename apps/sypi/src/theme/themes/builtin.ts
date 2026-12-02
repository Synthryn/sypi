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
      canvas: "#1a1a1f",
      surface: "#26262c",
      raised: "#33333b",
      overlay: "#40404a",
      ink: "#f3f3f7",
      subtle: "#b8b8c2",
      border: "#ffffff17",
      accent: "#f16a46",
      focus: "#a6a0f5",
      mist: "#ffffff0d",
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
      accent: "#b8482b",
      focus: "#6659b8",
      mist: "#1d1b180d",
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

/** The 25 dark and 25 light built-in themes; the palettes beyond the core parse on first use. */
export function builtinThemes(): readonly ThemeSpec[] {
  all ??= [...CORE_THEMES, ...paletteThemes()];
  return all;
}

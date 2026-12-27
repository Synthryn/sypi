import { boolSetting, textSetting, type ReadSetting } from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Theme", label });

const themeAuto = boolSetting({
  id: "theme.auto",
  default: false,
  description:
    "Follow the light or dark appearance: the dark theme in dark mode, the light theme in light mode, switching while the app runs. A terminal that reports its own background decides; otherwise macOS's system appearance is read every few seconds, and elsewhere the terminal's COLORFGBG variable once at start. Off keeps the theme you chose.",
  ui: ui("Follow light/dark"),
});

const themeDark = textSetting({
  id: "theme.dark",
  default: "synthryn",
  description: "The theme used in dark mode when Follow light/dark is on.",
  ui: ui("Dark theme"),
});

const themeLight = textSetting({
  id: "theme.light",
  default: "github-light",
  description: "The theme used in light mode when Follow light/dark is on.",
  ui: ui("Light theme"),
});

export const SCHEME_SETTINGS = [themeAuto, themeDark, themeLight] as const;

export interface SchemeConfig {
  readonly auto: boolean;
  readonly dark: string;
  readonly light: string;
}

export function schemeConfig(get: ReadSetting): SchemeConfig {
  return { auto: get(themeAuto), dark: get(themeDark), light: get(themeLight) };
}

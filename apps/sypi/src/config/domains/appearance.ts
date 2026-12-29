import { isRecord } from "../files.ts";
import { ICON_KEYS } from "../../theme/icons/table.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  textSetting,
  type ReadSetting,
} from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Accessibility", label });

const isAscii = (text: string): boolean => /^\p{ASCII}*$/u.test(text);

const appearanceAscii = boolSetting({
  id: "appearance.ascii",
  default: false,
  description:
    "Draw every glyph (icons, markers, separators, spinners) with plain ASCII, for terminals and fonts without symbols.",
  ui: ui("ASCII mode"),
});

const appearanceLinear = boolSetting({
  id: "appearance.linear",
  default: false,
  description:
    "Linear mode for screen readers: nothing is drawn; the focused control and new replies, tool calls, approvals and questions are written as plain lines, and animations, spinners and the intro stay still. `--linear` does the same for one run, as does SYTUI_LINEAR=1. Needs a newer SyTUI than 0.1.0-alpha.1. Applies after the client remounts, which happens on change.",
  ui: ui("Linear mode (screen reader)"),
});

const appearanceHighContrast = boolSetting({
  id: "appearance.highContrast",
  default: false,
  description: "Raise the contrast of text, accent and status colours over the active theme.",
  ui: ui("High contrast"),
});

const appearanceColorVision = choiceSetting({
  id: "appearance.colorVision",
  default: "off",
  options: ["off", "deuteranopia", "protanopia", "tritanopia"] as const,
  description:
    "Shift the status colours (success, danger, warning, info) of any theme to hues that stay apart for this kind of colour vision: deuteranopia and protanopia (red-green) use blue and orange; tritanopia (blue-yellow) keeps green and red and moves warning and info.",
  ui: ui("Colour vision"),
});

const appearanceContrastRatio = intSetting({
  id: "appearance.contrastRatio",
  default: 7,
  min: 4,
  max: 21,
  description: "Contrast ratio (WCAG) text reaches against its surfaces in high contrast mode.",
  ui: ui("High contrast ratio"),
});

const appearanceAsciiMap = objectSetting<Record<string, string>>({
  id: "appearance.asciiMap",
  default: {
    "\u25c6": "*",
    "\u25cb": "o",
    "\u203a": ">",
    "\u25c7": "o",
    "\u25b8": ">",
    "\u25be": "v",
    "\u25ba": ">",
    "\u2713": "+",
    "\u25b2": "^",
    "\u2717": "x",
    "\u2715": "x",
    "\u00d7": "x",
    "\u276f": ">",
    "\u25d0": "o",
    "\u25d1": "o",
    "\u2191": "^",
    "\u23ce": "enter",
    "\u2630": "=",
    "\u25e7": "|",
    "\u2699": "*",
    "\u2315": "?",
    "\u25cf": "*",
    "\u25a0": "#",
    "\u00b7": "|",
    "\u2026": "...",
    "\u2014": "-",
    "\u2212": "-",
    "\u201c": '"',
    "\u201d": '"',
    "\u280b": "|",
    "\u2819": "/",
    "\u2839": "-",
    "\u2838": "\\",
    "\u283c": "|",
    "\u2834": "/",
    "\u2826": "-",
    "\u2827": "\\",
    "\u2807": "|",
    "\u280f": "/",
  },
  description:
    "ASCII replacement per character, in ASCII mode; a character not listed becomes the fallback.",
  ui: ui("ASCII replacements"),
  parse(value) {
    if (!isRecord(value)) return { error: "must be a table" };
    const map: Record<string, string> = {};
    for (const [key, text] of Object.entries(value)) {
      if (Array.from(key).length !== 1) return { error: `key "${key}" must be one character` };
      if (typeof text !== "string" || !isAscii(text)) {
        return { error: `"${key}" must map to ASCII text` };
      }
      map[key] = text;
    }
    return { value: map };
  },
});

const appearanceAsciiFallback = textSetting({
  id: "appearance.asciiFallback",
  default: "?",
  description: "What a character without an ASCII replacement becomes in ASCII mode.",
  pattern: /^[\x20-\x7e]*$/u,
  expect: "printable ASCII",
  empty: true,
  ui: ui("ASCII fallback"),
});

const icons = (label: string) => ({ tab: "Appearance", group: "Icons", label });

const appearanceIcons = textSetting({
  id: "appearance.icons",
  default: "auto",
  pattern: /^[a-z0-9][a-z0-9-]*$/u,
  expect:
    "an icon pack id (auto, unicode, nerd-font, ascii, emoji, minimal, outline, heavy, tags or one a package adds)",
  description:
    "The icon pack every glyph is drawn from: auto (unicode, or ascii when the locale is not UTF-8), unicode, nerd-font (needs a patched font), ascii, emoji, minimal, outline, heavy, tags, or a pack added to the themes folder. A glyph a pack lacks is drawn in unicode.",
  ui: icons("Icon pack"),
});

const appearanceIconOverrides = objectSetting<Record<string, string>>({
  id: "appearance.iconOverrides",
  default: {},
  description:
    "One glyph over the icon pack, by name: a theme icon (success), a setting path (todos.glyphs.done, tools.icons.bash) or a file glyph (file, folder, fileCode).",
  ui: icons("Icon overrides"),
  parse(value) {
    if (!isRecord(value)) return { error: "must be a table" };
    const map: Record<string, string> = {};
    for (const [key, glyph] of Object.entries(value)) {
      if (!ICON_KEYS.includes(key)) return { error: `"${key}" is not a known icon` };
      if (typeof glyph !== "string") return { error: `"${key}" must be text` };
      map[key] = glyph;
    }
    return { value: map };
  },
});

export const APPEARANCE_SETTINGS = [
  appearanceIcons,
  appearanceIconOverrides,
  appearanceAscii,
  appearanceLinear,
  appearanceHighContrast,
  appearanceContrastRatio,
  appearanceColorVision,
  appearanceAsciiMap,
  appearanceAsciiFallback,
] as const;

export interface AppearanceConfig {
  readonly ascii: boolean;
  /** Asked for by the setting, `--linear` or SYTUI_LINEAR=1. */
  readonly linear: boolean;
  readonly highContrast: boolean;
  readonly contrastRatio: number;
  readonly colorVision: "off" | "deuteranopia" | "protanopia" | "tritanopia";
  readonly asciiMap: Readonly<Record<string, string>>;
  readonly asciiFallback: string;
  readonly icons: string;
  readonly iconOverrides: Readonly<Record<string, string>>;
}

export function appearanceConfig(get: ReadSetting): AppearanceConfig {
  return {
    ascii: get(appearanceAscii),
    linear: get(appearanceLinear) || process.env["SYTUI_LINEAR"] === "1",
    highContrast: get(appearanceHighContrast),
    contrastRatio: get(appearanceContrastRatio),
    colorVision: get(appearanceColorVision),
    asciiMap: get(appearanceAsciiMap),
    asciiFallback: get(appearanceAsciiFallback),
    icons: get(appearanceIcons),
    iconOverrides: get(appearanceIconOverrides),
  };
}

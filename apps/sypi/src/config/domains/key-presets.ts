import {
  appliesWhen,
  choiceSetting,
  boolSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const KEY_PRESETS = ["default", "vim", "emacs", "lean"] as const;
export type KeyPreset = (typeof KEY_PRESETS)[number];

const ui = (label: string) => ({ tab: "Keys", group: "Key presets", label });

const preset = choiceSetting({
  id: "keys.preset",
  default: "default",
  options: KEY_PRESETS,
  description:
    "Key binding preset: default, vim (Esc on an empty composer enters a normal mode with j/k/g/G/ctrl-d/ctrl-u scrolling, / find and : palette) or emacs (ctrl-n/ctrl-p, ctrl-v/alt-v scrolling, ctrl-s find) or lean (ctrl-o expands the last tool card, ctrl-t shows or hides thinking, shift-tab picks the reasoning effort). Your own key bindings always win over the preset.",
  ui: ui("Preset"),
});
const VIM = { setting: { id: "keys.preset", value: "vim" } } as const;
const vimNormal = appliesWhen(
  textSetting({
    id: "keys.vimNormal",
    default: "escape",
    description: "The key that leaves insert mode (vim preset), pressed on an empty composer.",
    ui: ui("Vim: normal mode key"),
  }),
  VIM,
);
const vimStartMode = appliesWhen(
  choiceSetting({
    id: "keys.vimStartMode",
    default: "insert",
    options: ["insert", "normal"] as const,
    description:
      "Mode the vim preset starts in, and returns to after each message is sent: insert (type at once) or normal (press i to type).",
    ui: ui("Vim: start mode"),
  }),
  VIM,
);
const vimYankToClipboard = appliesWhen(
  boolSetting({
    id: "vim.yankToClipboard",
    default: false,
    description:
      "Vim preset: y, yy and the deleting commands also copy what they took to the system clipboard.",
    ui: ui("Vim: yank to clipboard"),
  }),
  VIM,
);
const vimPendingHint = appliesWhen(
  boolSetting({
    id: "vim.pendingHint",
    default: true,
    description:
      "Vim preset: show the keys typed so far for a command that is not finished, such as d or 2d, next to the mode badge.",
    ui: ui("Vim: show pending keys"),
  }),
  VIM,
);
const scrollLines = intSetting({
  id: "keys.scrollLines",
  default: 1,
  min: 1,
  max: 50,
  description: "Rows a one-line scroll key moves the conversation.",
  ui: ui("Scroll step (rows)"),
});
const halfPagePercent = intSetting({
  id: "keys.halfPagePercent",
  default: 50,
  min: 5,
  max: 100,
  description: "Share of the conversation's height a half-page scroll key moves, in percent.",
  ui: ui("Half page (%)"),
});
const pagePercent = intSetting({
  id: "keys.pagePercent",
  default: 90,
  min: 10,
  max: 100,
  description: "Share of the conversation's height a page scroll key moves, in percent.",
  ui: ui("Page (%)"),
});

const TEXT = textTable(
  "keys",
  { group: "Key presets" },
  {
    modeNormal: [
      "NORMAL",
      "Normal mode label",
      "Status line text while the vim preset is in normal mode; empty hides it.",
    ],
    modeInsert: [
      "INSERT",
      "Insert mode label",
      "Status line text while the vim preset is in insert mode; empty hides it.",
    ],
    modeOther: [
      "edit",
      "Other presets label",
      "Status line text under the default, emacs and lean presets, which have no modes; empty hides it.",
    ],
  },
);

export const KEY_PRESETS_SETTINGS = [
  preset,
  vimNormal,
  vimStartMode,
  vimYankToClipboard,
  vimPendingHint,
  scrollLines,
  halfPagePercent,
  pagePercent,
  ...Object.values(TEXT),
] as const;

export const keyPreset = preset;

export type KeyPresetsConfig = TextValues<typeof TEXT> & {
  readonly preset: KeyPreset;
  readonly vimNormal: string;
  readonly vimStartMode: "insert" | "normal";
  readonly yankToClipboard: boolean;
  readonly pendingHint: boolean;
  readonly scrollLines: number;
  readonly halfPagePercent: number;
  readonly pagePercent: number;
};

export function keyPresetsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): KeyPresetsConfig {
  return {
    ...textValues(TEXT, get),
    preset: get(preset),
    vimNormal: get(vimNormal),
    vimStartMode: get(vimStartMode),
    yankToClipboard: get(vimYankToClipboard),
    pendingHint: get(vimPendingHint),
    scrollLines: get(scrollLines),
    halfPagePercent: get(halfPagePercent),
    pagePercent: get(pagePercent),
  };
}

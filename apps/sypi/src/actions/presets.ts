import type { KeyPreset } from "../config/domains/key-presets.ts";
import type { ActionOverrides, KeymapOverride } from "./overrides.ts";
import { SCROLL_ACTIONS } from "./preset-meta.ts";

type Table = Readonly<Record<string, readonly string[]>>;

const VIM: Table = {
  "vim.down": ["j"],
  "vim.up": ["k"],
  "vim.halfDown": ["ctrl+d"],
  "vim.halfUp": ["ctrl+u"],
  "vim.top": ["g"],
  "vim.bottom": ["shift+g"],
  "vim.find": ["/"],
  "vim.palette": [":"],
  "vim.insert": ["i"],
  "vim.append": ["a"],
};

/** The chords emacs takes from other actions are given a new home in the same table. */
const EMACS: Table = {
  [SCROLL_ACTIONS.lineDown]: ["ctrl+n"],
  [SCROLL_ACTIONS.pageDown]: ["ctrl+v"],
  [SCROLL_ACTIONS.pageUp]: ["alt+v"],
  "find.open": ["ctrl+s"],
  "settings.open": ["ctrl+,", "ctrl+alt+s"],
  "session.new": ["ctrl+alt+n"],
  "composer.pasteImage": ["alt+i"],
  "panes.nvim.open": ["alt+shift+v"],
};

/** The lean chords for the tool, thinking and effort controls; the session switcher and the theme move to ctrl+alt+o and ctrl+alt+t. Shift+Tab stays focus-back outside this preset. */
const LEAN: Table = {
  "tool.expandLast": ["ctrl+o"],
  "thinking.toggle": ["ctrl+t"],
  "model.effortCycle": ["shift+tab"],
  "session.switch": ["ctrl+alt+o"],
  "theme.next": ["ctrl+alt+t"],
};

const TABLES: Readonly<Record<KeyPreset, Table>> = {
  default: {},
  vim: VIM,
  emacs: EMACS,
  lean: LEAN,
};

/** A preset key beats a shipped chord and loses to the user's own entry, unbinding included. */
export function withPreset(preset: KeyPreset, overrides: ActionOverrides): ActionOverrides {
  const table = TABLES[preset];
  const entries = Object.entries(table);
  if (entries.length === 0) return overrides;
  const keymap: Record<string, KeymapOverride> = Object.fromEntries(
    entries.map(([id, keys]) => [id, { keys, source: "preset" as const }]),
  );
  return { ...overrides, keymap: { ...keymap, ...overrides.keymap } };
}

export const presetKeys = (preset: KeyPreset, id: string): readonly string[] | undefined =>
  TABLES[preset][id];

import type { KeyPreset } from "../config/domains/key-presets.ts";
import type { ActionOverrides, KeymapOverride } from "./catalog.ts";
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
  [SCROLL_ACTIONS.lineUp]: ["ctrl+p"],
  [SCROLL_ACTIONS.pageDown]: ["ctrl+v"],
  [SCROLL_ACTIONS.pageUp]: ["alt+v"],
  "find.open": ["ctrl+s"],
  "session.new": ["ctrl+alt+n"],
  "palette.open": ["ctrl+shift+p", "super+shift+p"],
  "panes.nvim.open": ["alt+shift+v"],
};

const TABLES: Readonly<Record<KeyPreset, Table>> = { default: {}, vim: VIM, emacs: EMACS };

/**
 * The user's overrides over the preset's keys: an action the user rebinds (or unbinds) keeps
 * the user's keys; every other preset entry is marked as the preset's, which beats a shipped
 * chord but loses to the user's.
 */
export function withPreset(preset: KeyPreset, overrides: ActionOverrides): ActionOverrides {
  const table = TABLES[preset];
  const entries = Object.entries(table);
  if (entries.length === 0) return overrides;
  const keymap: Record<string, KeymapOverride> = Object.fromEntries(
    entries.map(([id, keys]) => [id, { keys, source: "preset" as const }]),
  );
  return { ...overrides, keymap: { ...keymap, ...overrides.keymap } };
}

/** `preset`'s entry for an action, if it has one: what resetting the user's own keys returns to. */
export const presetKeys = (preset: KeyPreset, id: string): readonly string[] | undefined =>
  TABLES[preset][id];

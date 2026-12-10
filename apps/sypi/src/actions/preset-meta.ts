import type { SypiConfig } from "../config/schema.ts";
import type { ActionMeta } from "./registry.ts";

/** The vim preset's normal-mode actions live in this key scope; the global keymap leaves them out. */
export const VIM_NORMAL_SCOPE = "vim.normal";

export const VIM_NORMAL = "vim.normal";
export const VIM_INSERT = "vim.insert";
export const VIM_APPEND = "vim.append";

/** Transcript scrolling: the default chords come from the `keys.scroll*` settings; a preset (or the user) rebinds them. */
export const SCROLL_ACTIONS = {
  lineUp: "transcript.lineUp",
  lineDown: "transcript.lineDown",
  halfPageUp: "transcript.halfPageUp",
  halfPageDown: "transcript.halfPageDown",
  pageUp: "transcript.pageUp",
  pageDown: "transcript.pageDown",
  top: "transcript.top",
} as const;

const scroll = (id: string, title: string, chord = ""): ActionMeta => ({
  id,
  title,
  palette: false,
  ...(chord === "" ? {} : { keys: [chord] }),
});
const vim = (id: string, title: string): ActionMeta => ({
  id,
  title,
  keyScope: VIM_NORMAL_SCOPE,
  palette: false,
});

/** The scroll actions and the vim preset's actions; only the vim ones have no key outside their preset. */
export function presetMeta(keys: SypiConfig["keys"]): ActionMeta[] {
  return [
    scroll(SCROLL_ACTIONS.lineUp, "Scroll up", keys.scrollLineUp),
    scroll(SCROLL_ACTIONS.lineDown, "Scroll down", keys.scrollLineDown),
    scroll(SCROLL_ACTIONS.halfPageUp, "Scroll up half a page", keys.scrollHalfPageUp),
    scroll(SCROLL_ACTIONS.halfPageDown, "Scroll down half a page", keys.scrollHalfPageDown),
    scroll(SCROLL_ACTIONS.pageUp, "Scroll up a page", keys.scrollPageUp),
    scroll(SCROLL_ACTIONS.pageDown, "Scroll down a page", keys.scrollPageDown),
    scroll(SCROLL_ACTIONS.top, "Scroll to the first message", keys.scrollTop),
    { id: VIM_NORMAL, title: "Vim: normal mode", palette: false },
    vim("vim.down", "Vim: scroll down"),
    vim("vim.up", "Vim: scroll up"),
    vim("vim.halfDown", "Vim: scroll down half a page"),
    vim("vim.halfUp", "Vim: scroll up half a page"),
    vim("vim.top", "Vim: first message"),
    vim("vim.bottom", "Vim: live end"),
    vim("vim.find", "Vim: find in conversation"),
    vim("vim.palette", "Vim: command palette"),
    vim(VIM_INSERT, "Vim: insert mode"),
    vim(VIM_APPEND, "Vim: append (insert mode)"),
  ];
}

/** What each vim normal-mode action does when it is not a mode change: the action it runs. */
export const VIM_RUNS: Readonly<Record<string, string>> = {
  "vim.down": SCROLL_ACTIONS.lineDown,
  "vim.up": SCROLL_ACTIONS.lineUp,
  "vim.halfDown": SCROLL_ACTIONS.halfPageDown,
  "vim.halfUp": SCROLL_ACTIONS.halfPageUp,
  "vim.top": SCROLL_ACTIONS.top,
  "vim.bottom": "transcript.jumpTail",
  "vim.find": "find.open",
  "vim.palette": "palette.open",
};

import { PANES_FULLSCREEN, PANES_LAZYGIT, PANES_NVIM } from "../features/panes/model.ts";
import { SCROLL_ACTIONS } from "./preset-meta.ts";
import type { ActionMeta } from "./registry.ts";

/** The setting an action's default keys come from, by action id. */
const KEY_SETTINGS: Readonly<Record<string, string>> = {
  "theme.next": "keys.themeNext",
  "app.quit": "keys.quit",
  "center.open": "center.key",
  "find.open": "find.key",
  "agents.open": "keys.agents",
  "agents.stop": "keys.agentsStop",
  "focus.toggle": "keys.focus",
  "app.suspend": "keys.suspend",
  "composer.editDraft": "keys.editDraft",
  "plan.toggle": "keys.planToggle",
  "thinking.toggle": "keys.thinkingToggle",
  "tools.activity.cycle": "keys.toolActivity",
  "cheatsheet.open": "keys.cheatsheet",
  "contextmenu.open": "keys.contextMenu or keys.contextMenuAlt",
  [SCROLL_ACTIONS.lineUp]: "keys.scrollLineUp",
  [SCROLL_ACTIONS.lineDown]: "keys.scrollLineDown",
  [SCROLL_ACTIONS.halfPageUp]: "keys.scrollHalfPageUp",
  [SCROLL_ACTIONS.halfPageDown]: "keys.scrollHalfPageDown",
  [SCROLL_ACTIONS.pageUp]: "keys.scrollPageUp",
  [SCROLL_ACTIONS.pageDown]: "keys.scrollPageDown",
  [SCROLL_ACTIONS.top]: "keys.scrollTop",
  [PANES_LAZYGIT]: "keys.lazygit",
  [PANES_NVIM]: "keys.nvim",
  [PANES_FULLSCREEN]: "keys.paneFullscreen",
  "split.toggle": "keys.split",
  "split.wider": "keys.splitWider",
  "split.narrower": "keys.splitNarrower",
};

let shippedKeys: ReadonlyMap<string, string> | undefined;

/**
 * Names each action's key setting, and marks the ones whose setting no longer holds the `shipped`
 * chord: those keys are the person's own choice.
 */
export function withKeySettings(
  meta: readonly ActionMeta[],
  shipped: () => readonly ActionMeta[],
): ActionMeta[] {
  shippedKeys ??= new Map(shipped().map((m) => [m.id, m.keys?.join() ?? ""]));
  return meta.map((m) => {
    const keySetting = KEY_SETTINGS[m.id];
    if (keySetting === undefined) return m;
    const keyChosen = (m.keys?.join() ?? "") !== shippedKeys?.get(m.id);
    return { ...m, keySetting, keyChosen };
  });
}

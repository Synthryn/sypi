import { buildKeymap } from "./actions/keymap.ts";
import { keyBindings } from "./actions/defaults.ts";
import type { SypiConfig } from "./config/schema.ts";

/** What is fixed for one mount: the keymap SyTUI compiles at start, the terminal options and the presentation; a change remounts. */
export const bindingsKey = (c: SypiConfig): string =>
  JSON.stringify([keyBindings(c), terminalOptions(c), c.ui.mode]);
export const terminalOptions = ({ environment: e }: SypiConfig) => ({
  // Ctrl+C reaches the keymap (a draft is cleared, not lost); closeOnSignals keeps the process signals closing the app.
  advanced: { interrupts: { enabled: false } },
  copyOnSelect: e.copyOnSelect,
  mouse: e.mouse,
  hyperlinks: e.hyperlinks,
  frameBudgetMs: e.frameBudgetMs,
  notifications: e.notifications,
  copyHosts: e.copyHosts,
  // "auto" stays unsent so SYTUI_RENDERER and NO_COLOR can still pick the renderer.
  ...(e.renderer === "auto" ? {} : { renderer: e.renderer }),
  ...(e.colorDepth === undefined ? {} : { colorDepth: e.colorDepth }),
  ...(e.locale === undefined ? {} : { locale: e.locale }),
});

/** Whether the key settings compile into a keymap. */
export function compiles(c: SypiConfig): boolean {
  try {
    buildKeymap(c);
    return true;
  } catch {
    return false;
  }
}

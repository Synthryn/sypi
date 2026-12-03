import { keyBindings } from "./actions/defaults.ts";
import type { SypiConfig } from "./config/schema.ts";

/** What SyTUI reads once at start: the keymap and the terminal environment options; a change remounts. */
export const bindingsKey = (c: SypiConfig): string =>
  JSON.stringify([keyBindings(c), terminalOptions(c)]);
export const terminalOptions = ({ environment: e }: SypiConfig) => ({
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

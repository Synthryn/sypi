import { buildKeymap } from "./actions/keymap.ts";
import { keyBindings } from "./actions/defaults.ts";
import type { SypiConfig } from "./config/schema.ts";

/** What is fixed for one mount: the terminal options and the presentation; a change remounts. */
export const mountKey = (c: SypiConfig): string => JSON.stringify([terminalOptions(c), c.ui.mode]);
/** The key settings: a change replaces the running app's keymap. */
export const keysKey = (c: SypiConfig): string => JSON.stringify(keyBindings(c));
export const terminalOptions = ({ environment: e, ui }: SypiConfig) => ({
  text: "terminal" as const, // the user's terminal font draws every glyph, pixel surfaces included
  advanced: {
    // Ctrl+C reaches the keymap (a draft is cleared, not lost); closeOnSignals keeps the process signals closing the app.
    // Job control repaints after `fg` and lets the suspend action stop the client (POSIX only).
    interrupts: { enabled: false, jobControl: process.platform !== "win32" },
    // Minimal lives under the terminal's own scrollback: finished turns are written above a footer that fits its content.
    ...(ui.mode === "minimal"
      ? ({
          screenMode: "split-footer",
          footerHeight: "auto",
          resizeScrollback: e.resizeScrollback,
        } as const)
      : {}),
  },
  copyOnSelect: e.copyOnSelect,
  mouse: e.mouse,
  hyperlinks: e.hyperlinks,
  textSizing: e.textSizing,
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

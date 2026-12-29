import { buildKeymap, keyProblems } from "./actions/keymap.ts";
import { diagnostics } from "./diagnostics.ts";
import { keyBindings } from "./actions/defaults.ts";
import type { SypiConfig } from "./config/schema.ts";
import { setPollFocus } from "./state/frame.ts";
import { noteKey } from "./actions/chord-hint.tsx";
import { LINEAR_SUPPORTED } from "./features/linear/support.ts";

/** What is fixed for one mount: the terminal options and the presentation; a change remounts. */
export const mountKey = (c: SypiConfig): string => {
  // Reduced motion applies live in SyPi: it must not restart the UI, so SyTUI reads it at the next mount.
  const { styleEnvironment: _, ...options } = terminalOptions(c);
  return JSON.stringify([options, c.ui.mode]);
};
/** The key settings: a change replaces the running app's keymap. */
export const keysKey = (c: SypiConfig): string =>
  JSON.stringify([keyBindings(c), c.keys.chordTimeoutMs]);
/**
 * The inline presentation's terminal options. "preserve": "rebuild" can erase the shell's earlier
 * history. "clear": the message box and menus do not stay behind after quitting (the published SyTUI
 * ignores it). No `footerAnchor: "cursor"`: a footer that grows there erases written rows.
 * "passthrough": the wheel and plain drag stay the terminal's; the footer is keyed.
 */
const INLINE_TERMINAL = {
  screenMode: "split-footer",
  footerHeight: "auto",
  resizeScrollback: "preserve",
  exitFooter: "clear",
  mouseCapture: "passthrough",
} as const;
export const terminalOptions = ({ environment: e, progress, ui, appearance }: SypiConfig) => ({
  // Absent rather than false: SyTUI reads SYTUI_LINEAR itself when it is not named.
  ...(appearance.linear && LINEAR_SUPPORTED ? { linear: true } : {}),
  // Unset, SyTUI's own reading of the system stands.
  ...(progress.motionChoice === undefined
    ? {}
    : { styleEnvironment: { reducedMotion: progress.motionChoice } }),
  // terminal: the user's font draws every glyph, pixel surfaces included
  text: e.textFont === "proportional" ? ("pixel" as const) : ("terminal" as const),
  advanced: {
    // Ctrl+C reaches the keymap (a draft is cleared, not lost); closeOnSignals keeps the process signals closing the app.
    // Job control repaints after `fg` and lets the suspend action stop the client (POSIX only).
    interrupts: { enabled: false, jobControl: process.platform !== "win32" },
    ...(ui.mode === "inline" ? INLINE_TERMINAL : {}),
  },
  copyOnSelect: e.copyOnSelect,
  mouse: e.mouse,
  // File polls rest while the terminal is unfocused.
  interactionOptions: {
    onFocus: ({ focused }: { readonly focused: boolean }) => setPollFocus(focused),
    onKey: noteKey,
  },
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

export function compiles(c: SypiConfig): boolean {
  try {
    buildKeymap(c);
    for (const problem of keyProblems(c)) diagnostics.report(problem);
    return true;
  } catch {
    return false;
  }
}

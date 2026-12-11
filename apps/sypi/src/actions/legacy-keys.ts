import { normalizeChord } from "./catalog.ts";

/** Keys whose Ctrl form is another key's byte (Tab, Enter, Backspace, newline) on a legacy terminal. */
const CONTROL_ALIASES: readonly string[] = ["h", "i", "j", "m"];
/** Keys a legacy terminal sends alone or behind Escape (Alt), never with Ctrl or Shift. */
const BARE_ONLY: readonly string[] = ["enter", "return", "backspace", "escape", "esc", "space"];

/**
 * Whether a terminal without enhanced key reporting (tmux, Terminal.app, mosh, most phone SSH)
 * can send the chord as itself: Super never arrives, Ctrl only reaches a letter (and Shift is
 * lost on it), punctuation and digits drop Ctrl, and Enter, Backspace, Escape and Space only
 * gain Alt. Arrows, paging and function keys carry every modifier.
 */
export function legacySends(chord: string): boolean {
  const parts = normalizeChord(chord).split("+");
  const key = parts.pop() ?? "";
  const ctrl = parts.includes("ctrl");
  const shift = parts.includes("shift");
  if (parts.includes("super")) return false;
  if (key === "tab") return !ctrl;
  if (BARE_ONLY.includes(key)) return !ctrl && !shift;
  if (key.length !== 1 || !ctrl) return true;
  return /^[a-z]$/u.test(key) && !shift && !CONTROL_ALIASES.includes(key);
}

/** The keys the current terminal can send, in their order: all of them once enhanced keys are on. */
export const sendableKeys = (keys: readonly string[], enhanced: boolean): readonly string[] =>
  enhanced ? keys : keys.filter(legacySends);

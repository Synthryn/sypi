import type { DirectKeyEvent } from "@synthryn/sytui";

/**
 * What a key press says to a shortcut. SyTUI names Ctrl `ctrl` on the key events of elements and
 * `control` on the raw ones.
 */
export type KeyPress = Pick<DirectKeyEvent, "key" | "shortcutKey"> & {
  readonly modifiers: readonly string[];
};

/** Line moves and deletes a text field makes with Ctrl: readline's start, end and kills. */
const LINE_EDITS: readonly string[] = ["a", "e", "k", "u", "w"];

/**
 * Whether a key is a line edit the focused text field makes, so a page's own keys must leave it to
 * the field: Ctrl+A/E/K/U/W, Alt+B/F word moves, and Ctrl or Alt with Backspace/Delete. A terminal
 * sends Cmd+Left, Cmd+Right and Cmd+Backspace as Ctrl+A, Ctrl+E and Ctrl+U, so a page key there
 * would act on a plain edit (dropping staged settings on a word delete). Character moves
 * (Ctrl+B/F/D/H) stay free for pages: the arrows, Backspace and Delete make those edits.
 */
export function fieldEdit(event: KeyPress): boolean {
  const { modifiers } = event;
  if (modifiers.includes("meta") || modifiers.includes("super")) return false;
  const control = modifiers.includes("ctrl") || modifiers.includes("control");
  const alt = modifiers.includes("alt");
  const typed = event.shortcutKey;
  const key = typed.toLowerCase();
  // A capital letter is a Shift chord: terminals send Alt+Shift+B as Alt with a capital B.
  const shift = modifiers.includes("shift") || (typed.length === 1 && typed !== key);
  if (key === "backspace" || key === "delete") return control || alt;
  if (shift) return false;
  if (control && !alt) return LINE_EDITS.includes(key);
  return alt && !control && (key === "b" || key === "f");
}

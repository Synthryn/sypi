import { normalizeChord } from "../../../actions/catalog.ts";
import type { PanelKey } from "./types.ts";

/** Key names as the keymap spells them, from the names a key event carries. */
const NAMES: Readonly<Record<string, string>> = {
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  " ": "space",
  "+": "plus",
  esc: "escape",
  return: "enter",
  del: "delete",
};

/** A key press on its own changes no chord. */
const MODIFIER_KEYS = ["shift", "control", "alt", "meta", "super", "capslock"];

const MODIFIER_NAMES: Readonly<Record<string, string>> = { control: "ctrl", meta: "super" };

/** The chord a key event spells (`ctrl+shift+p`), or `undefined` for a bare modifier. */
export function chordOf(event: PanelKey): string | undefined {
  const typed = event.shortcutKey ?? event.key;
  const name = typed.toLowerCase();
  if (MODIFIER_KEYS.includes(name)) return undefined;
  const mods = event.modifiers.map((mod) => MODIFIER_NAMES[mod] ?? mod);
  // A terminal sends Alt+Shift+S as Alt with a capital S: the capital is the Shift.
  if (typed.length === 1 && typed !== name) mods.push("shift");
  return normalizeChord([...mods, NAMES[name] ?? name].join("+"));
}

/** The chord in the form `chordOf` gives. */
function canonical(chord: string): string {
  const parts = chord.trim().toLowerCase().split("+");
  const key = parts.pop() ?? "";
  return normalizeChord([...parts, NAMES[key] ?? key].join("+"));
}

export const pressed = (event: PanelKey, chord: string): boolean =>
  chord !== "" && chordOf(event) === canonical(chord);

import { formatChord } from "../actions/chord-text.ts";

/** A set key as a hint names it; a bare character stays as typed (`n` and `N` differ). */
export const keyText = (chord: string): string => (chord.length > 1 ? formatChord(chord) : chord);

/** Alternatives of one hint: `Shift+Left/Right` where they share their modifiers. */
function alternatives(chords: readonly string[]): string {
  const [first = ""] = chords;
  const shared = first.slice(0, first.lastIndexOf("+") + 1);
  return chords
    .map((chord, at) =>
      at > 0 && shared !== "" && chord.startsWith(shared)
        ? formatChord(chord.slice(shared.length))
        : keyText(chord),
    )
    .join("/");
}

/**
 * A hint line with each `{pin}` as the key `group` now holds in `keyPin`, and `{next}/{prev}` as
 * both. A hint whose keys are all empty goes; a name without such a setting stays as written.
 */
export function keyHints(hints: string, group: object): string {
  return hints
    .split(/\s{2,}/u)
    .flatMap((entry) => {
      let unbound = false;
      const filled = entry.replace(/\{\w+\}(?:\/\{\w+\})*/gu, (written) => {
        const chords = written
          .slice(1, -1)
          .split("}/{")
          .map((name): unknown =>
            Reflect.get(group, `key${name.slice(0, 1).toUpperCase()}${name.slice(1)}`),
          );
        if (!chords.every((chord) => typeof chord === "string")) return written;
        const bound = chords.filter((chord) => chord !== "");
        unbound ||= bound.length === 0;
        return alternatives(bound);
      });
      return unbound ? [] : [filled];
    })
    .join("  ");
}

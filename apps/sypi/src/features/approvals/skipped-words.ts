import { formatChord } from "../../actions/chord-text.ts";
import { hintKey } from "../../actions/hint-keys.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { cells } from "../../text/graphemes.ts";
import type { SkippedWords } from "../../ui/read-to-end.tsx";
import { withCount } from "./model.ts";

/** The line that counts the rows jumped over, with the key that leads to them where it fits. */
export const skippedWords =
  (
    settings: SypiConfig["approvals"],
    chords: ReadonlyMap<string, readonly string[]>,
  ): SkippedWords =>
  (count, up, width) => {
    const words = withCount(settings.notShown, count);
    const way = up ? "Up" : "Down";
    const chord =
      hintKey(chords.get(`approval.page${way}`) ?? []) ??
      hintKey(chords.get(`approval.scroll${way}`) ?? []);
    if (chord === undefined || !settings.showKeys) return words;
    const whole = `${words} (${formatChord(chord)})`;
    return cells(whole) <= width ? whole : words;
  };

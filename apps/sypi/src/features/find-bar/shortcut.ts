import type { SypiConfig } from "../../config/schema.ts";
import { matchesChord } from "../composer/model.ts";
import type { KeyPress } from "../../ui/field-keys.ts";

export const FIND_OPEN = "find.open";

/**
 * The action a key typed in the composer asks for instead of editing the text: the find key, as the
 * key settings and preset resolve it, opens the find bar (the text field would take it as a cursor
 * move).
 */
export function composerShortcut(
  event: KeyPress,
  config: SypiConfig,
  findKeys: readonly string[] = [config.keys.find],
): string | undefined {
  return config.find.enabled && findKeys.some((chord) => matchesChord(event, chord))
    ? FIND_OPEN
    : undefined;
}

import type { SypiConfig } from "../../config/schema.ts";
import { CHEATSHEET_OPEN, opensCheatsheet } from "../cheatsheet/trigger.ts";
import { matchesChord } from "../composer/model.ts";

export const FIND_OPEN = "find.open";

/**
 * The action a key typed in the composer asks for instead of editing the text: `?` on an empty
 * draft opens the shortcut sheet, and the find key (as the key settings and preset resolve it) opens the find bar (the text field would
 * otherwise take it as a cursor move).
 */
export function composerShortcut(
  event: { readonly key: string; readonly modifiers: readonly string[] },
  draft: string,
  config: SypiConfig,
  findKeys: readonly string[] = [config.keys.find],
): string | undefined {
  if (opensCheatsheet(event, draft, config.cheatsheet.questionMark)) return CHEATSHEET_OPEN;
  return config.find.enabled && findKeys.some((chord) => matchesChord(event, chord))
    ? FIND_OPEN
    : undefined;
}

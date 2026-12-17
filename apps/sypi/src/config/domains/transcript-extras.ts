import { CHAT_SETTINGS } from "./chat.ts";
import { EXPLORER_SETTINGS } from "./explorer.ts";
import { FIND_SETTINGS } from "./find.ts";
import { HERO_SETTINGS } from "./hero.ts";
import { ZEN_MESSAGES_SETTINGS } from "./zen-messages.ts";
import { KEY_PRESETS_SETTINGS } from "./key-presets.ts";
import { OUTLINE_SETTINGS } from "./outline.ts";
import { PROGRESS_SETTINGS } from "./progress.ts";
import { transcriptThinkingHidden } from "./transcript.ts";
import { TURNS_SETTINGS } from "./turns.ts";

/** Hidden thinking, turn headers, find, the outline, progress spinners and key presets, in Settings order. */
export const TRANSCRIPT_EXTRAS_SETTINGS = [
  transcriptThinkingHidden,
  ...CHAT_SETTINGS,
  ...ZEN_MESSAGES_SETTINGS,
  ...TURNS_SETTINGS,
  ...FIND_SETTINGS,
  ...OUTLINE_SETTINGS,
  ...PROGRESS_SETTINGS,
  ...HERO_SETTINGS,
  ...KEY_PRESETS_SETTINGS,
  ...EXPLORER_SETTINGS,
] as const;

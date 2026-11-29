import { FIND_SETTINGS } from "./find.ts";
import { HERO_SETTINGS } from "./hero.ts";
import { OUTLINE_SETTINGS } from "./outline.ts";
import { PROGRESS_SETTINGS } from "./progress.ts";
import { SESSION_TABS_SETTINGS } from "./session-tabs.ts";
import { TURNS_SETTINGS } from "./turns.ts";

/** Turn headers, the transcript outline progress spinners, session tabs and the landing, in Settings order. */
export const TRANSCRIPT_EXTRAS_SETTINGS = [
  ...TURNS_SETTINGS,
  ...FIND_SETTINGS,
  ...OUTLINE_SETTINGS,
  ...PROGRESS_SETTINGS,
  ...SESSION_TABS_SETTINGS,
  ...HERO_SETTINGS,
] as const;

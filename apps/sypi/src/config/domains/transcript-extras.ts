import { OUTLINE_SETTINGS } from "./outline.ts";
import { PROGRESS_SETTINGS } from "./progress.ts";
import { TURNS_SETTINGS } from "./turns.ts";

/** Turn headers, the transcript outline and progress spinners, in Settings order. */
export const TRANSCRIPT_EXTRAS_SETTINGS = [
  ...TURNS_SETTINGS,
  ...OUTLINE_SETTINGS,
  ...PROGRESS_SETTINGS,
] as const;

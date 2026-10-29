import type { RuntimeTranscriptEntry } from "../shell/shell.tsx";

/** Matches the runtime's independent bounds for saved plugin publications and conversation. */
export const TRANSCRIPT_WINDOW = 32;

/** Saved plugin publications (`plugin-*`) are bounded separately so they never evict conversation. */
export function boundTranscript(
  entries: readonly RuntimeTranscriptEntry[],
): RuntimeTranscriptEntry[] {
  const saved = entries.filter((entry) => entry.id.startsWith("plugin-"));
  const conversation = entries.filter((entry) => !entry.id.startsWith("plugin-"));
  return [...saved.slice(-TRANSCRIPT_WINDOW), ...conversation.slice(-TRANSCRIPT_WINDOW)];
}

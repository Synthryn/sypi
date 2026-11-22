import type { LibraryConfig } from "../../config/domains/library.ts";
import { RECOVERY_STATES, type RecoveryName } from "../../runtime/control.ts";

/** What the search field asks of the list beyond its words. */
export interface LibraryFilter {
  readonly text: string;
  readonly profileId: string | undefined;
  readonly state: RecoveryName | undefined;
  readonly pinned: boolean;
}

/**
 * Splits the search field into its filter words (`profile:work`, `state:completed`, `is:pinned`,
 * spelled as the settings say) and the rest, which searches titles. A filter word with a value it
 * cannot use stays part of the text, so the list shows that nothing matches.
 */
export function parseFilter(query: string, words: LibraryConfig): LibraryFilter {
  let profileId: string | undefined;
  let state: RecoveryName | undefined;
  let pinned = false;
  const rest: string[] = [];
  for (const token of query.trim().split(/\s+/u)) {
    const lower = token.toLowerCase();
    const value = (word: string): string | undefined =>
      word !== "" && lower.startsWith(word.toLowerCase()) ? token.slice(word.length) : undefined;
    const profile = value(words.filterProfile);
    const named = value(words.filterState)?.toLowerCase();
    if (words.filterPinned !== "" && lower === words.filterPinned.toLowerCase()) pinned = true;
    else if (profile !== undefined && profile !== "") profileId = profile;
    else if (named !== undefined && RECOVERY_STATES.some((known) => known === named)) {
      state = RECOVERY_STATES.find((known) => known === named);
    } else if (token !== "") rest.push(token);
  }
  return { text: rest.join(" "), profileId, state, pinned };
}

/** Identifies the part of a filter the runtime answers; the pinned flag and the text are local. */
export const remoteKey = (filter: LibraryFilter): string | undefined =>
  filter.profileId === undefined && filter.state === undefined
    ? undefined
    : `${filter.profileId ?? ""}\0${filter.state ?? ""}`;

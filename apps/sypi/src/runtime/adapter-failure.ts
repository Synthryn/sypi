import type { RuntimeEntry } from "./adapter.ts";
import * as titles from "../../../../packages/protocol/src/blocked-session.ts";

/** The marker a failed turn's runtime-worded title puts on its card. */
const FAILURE_FLAGS: Readonly<
  Record<string, Partial<Record<"blocked" | "refused" | "limit" | "unknown" | "interrupted", true>>>
> = {
  [titles.BLOCKED_SESSION_TITLE]: { blocked: true },
  [titles.REQUEST_REFUSED_TITLE]: { refused: true },
  [titles.TURN_LIMIT_TITLE]: { limit: true },
  [titles.OUTCOME_UNKNOWN_TITLE]: { unknown: true },
  [titles.INTERRUPTED_TURN_TITLE]: { interrupted: true },
};

/** What a failed reply's event says besides its message ID. */
export function failureOf(entry: RuntimeEntry) {
  const reason = [entry.reason, entry.error].find((text) => text !== undefined && text !== "");
  return {
    ...(reason === undefined ? {} : { reason }),
    ...(entry.reason === undefined ? {} : { partial: true }),
    ...(entry.title === undefined ? {} : FAILURE_FLAGS[entry.title]),
  };
}

import * as titles from "../../../../packages/protocol/src/blocked-session.ts";

/** The marker a failed turn's runtime-worded title puts on its card. */
export const FAILURE_FLAGS: Readonly<
  Record<string, Partial<Record<"blocked" | "refused" | "limit" | "unknown" | "interrupted", true>>>
> = {
  [titles.BLOCKED_SESSION_TITLE]: { blocked: true },
  [titles.REQUEST_REFUSED_TITLE]: { refused: true },
  [titles.TURN_LIMIT_TITLE]: { limit: true },
  [titles.OUTCOME_UNKNOWN_TITLE]: { unknown: true },
  [titles.INTERRUPTED_TURN_TITLE]: { interrupted: true },
};

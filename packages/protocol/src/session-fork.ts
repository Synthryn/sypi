import { catalogRecord } from "./session-catalog.ts";

/**
 * Forking a session copies its conversation up to one message into a new session (a session is the
 * profile it runs under, so the caller first makes a copy of the profile and names it as `targetProfileId`).
 *
 * Additive contract: a runtime that does not know these requests answers them with an error and the
 * client then offers no fork.
 *
 * - request `client.session.fork` `{ targetProfileId, excerptChars, messageId?, title? }` -> `SessionForkResult`.
 *   `title` becomes the new session's library title.
 *   `messageId` is `user-<submission>` or `assistant-<submission>`; without it the last finished reply
 *   is used. Refused while a run is active, for a target that already has history, and for a reply that
 *   is not finished. The caller must be the user.
 * - request `client.session.forks.list` `{}` -> `{ forks: SessionForkLink[] }`.
 */
export interface SessionForkResult {
  /** The message the fork ends at, named as in the session it was forked from. */
  readonly messageId: string;
  /** The start of that message's text, whitespace collapsed, at most `excerptChars` characters. */
  readonly excerpt: string;
  /** Submissions copied into the new session. */
  readonly copied: number;
}

/** Where a session came from. */
export interface SessionForkLink {
  readonly sessionId: string;
  readonly parentSessionId: string;
  readonly messageId: string;
  readonly excerpt: string;
}

/** Longest excerpt a runtime keeps with a fork link. */
export const MAX_FORK_EXCERPT = 500;

const ID_LIMIT = 256;
const MAX_FORKS = 100_000;

const identifier = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= ID_LIMIT &&
  !value.includes("\0");

const excerpt = (value: unknown): value is string =>
  typeof value === "string" && Array.from(value).length <= MAX_FORK_EXCERPT;

export function parseSessionForkResult(value: unknown): SessionForkResult | undefined {
  if (
    !catalogRecord(value, ["messageId", "excerpt", "copied"]) ||
    !identifier(value["messageId"]) ||
    !excerpt(value["excerpt"]) ||
    !Number.isSafeInteger(value["copied"]) ||
    (value["copied"] as number) < 0
  )
    return undefined;
  return {
    messageId: value["messageId"],
    excerpt: value["excerpt"],
    copied: value["copied"] as number,
  };
}

/** Validates the `client.session.forks.list` answer; undefined when it is not a well-formed list. */
export function parseSessionForkLinks(value: unknown): readonly SessionForkLink[] | undefined {
  if (!catalogRecord(value, ["forks"]) || !Array.isArray(value["forks"])) return undefined;
  const forks: unknown[] = value["forks"];
  if (forks.length > MAX_FORKS) return undefined;
  const links: SessionForkLink[] = [];
  for (const item of forks) {
    if (
      !catalogRecord(item, ["sessionId", "parentSessionId", "messageId", "excerpt"]) ||
      !identifier(item["sessionId"]) ||
      !identifier(item["parentSessionId"]) ||
      !identifier(item["messageId"]) ||
      !excerpt(item["excerpt"])
    )
      return undefined;
    links.push({
      sessionId: item["sessionId"],
      parentSessionId: item["parentSessionId"],
      messageId: item["messageId"],
      excerpt: item["excerpt"],
    });
  }
  return links;
}

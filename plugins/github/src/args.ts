import type { Github, Page, Repository } from "./api.ts";
import type { PrStatus } from "./status.ts";
import type { Node } from "./cards.ts";
import { REPOSITORY } from "./config.ts";
import { GithubError, NoPullRequest } from "./http.ts";
import { MAX_NOTES, MAX_ROWS, type Reading } from "./render.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";
export type Args = Readonly<Record<string, unknown>>;
export interface ToolContext {
  readonly api: Github;
  /** Repository used when a call names none. */
  readonly fallback: string | undefined;
  /** Rows a list returns when the call names no `limit`. */
  readonly pageSize: number;
  /** Review comments the pull request card lists. */
  readonly panelComments: number;
  /** Branch the workspace is on, for tools that default to its pull request. */
  readonly branch: string | undefined;
  /** `owner/name` of the workspace's `origin` remote when it is on the configured host. */
  readonly origin: string | undefined;
  /** The program git steps run (the `gitCommand` setting). */
  readonly gitCommand: string;
}
export interface ToolResult {
  readonly output: object;
  /** A card for the session panel, when the result has one. */
  readonly card?: Node;
  /** The pull request's state for the status line, when the result is one. */
  readonly status?: PrStatus;
}

export function repositoryOf(args: Args, fallback: string | undefined): Repository {
  const named = args["repository"];
  const value = named === undefined ? fallback : named;
  if (typeof value !== "string" || !REPOSITORY.test(value))
    throw new GithubError(
      "No repository: pass repository as owner/name, set it in the package settings, or run in a checkout whose origin is on the configured GitHub host.",
    );
  return value as Repository;
}
export const integer = (args: Args, key: string): number => {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new GithubError(`${key} must be a positive integer`);
  return value as number;
};
export const optional = (args: Args, key: string): number | undefined =>
  args[key] === undefined ? undefined : integer(args, key);
export const word = (
  args: Args,
  key: string,
  allowed: readonly string[],
  fallback: string,
): string => {
  const value = args[key] ?? fallback;
  if (typeof value !== "string" || !allowed.includes(value))
    throw new GithubError(`${key} must be one of ${allowed.join(", ")}`);
  return value;
};
export const string = (args: Args, key: string): string | undefined => {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};
/** A user name for a search qualifier: whitespace or `:` would add qualifiers of the caller's choosing. */
export const login = (args: Args, key: string): string | undefined => {
  const value = string(args, key);
  if (value !== undefined && /[\s:]/u.test(value))
    throw new GithubError(`${key} must be one user name, without spaces or ":"`);
  return value;
};
export const page = (args: Args, ctx: ToolContext): Page => ({
  limit: Math.min(optional(args, "limit") ?? ctx.pageSize, MAX_ROWS),
  page: optional(args, "page") ?? 1,
});
export const incomplete = (what: string) =>
  `${what} was incomplete: the response was cut at its size cap, so some fields are missing.`;
export const known = (
  meta: Record<string, string | null | undefined | false>,
): { key: string; value: string }[] =>
  Object.entries(meta).flatMap(([key, value]) =>
    value ? [{ key, value: clipLine(value, 400) }] : [],
  );
export const finish = (value: Reading): Reading => ({
  ...value,
  rows: value.rows.slice(0, MAX_ROWS),
  notes: value.notes.slice(0, MAX_NOTES).map((entry) => clipLine(entry, 300)),
});

/** The number a call names, else the open pull request of the workspace's branch. */
export async function pullNumber(
  args: Args,
  ctx: ToolContext,
  repository: Repository,
): Promise<number> {
  if (args["number"] !== undefined) return integer(args, "number");
  if (ctx.branch === undefined)
    throw new GithubError("No pull request number given and the workspace is not on a branch.");
  const [owner = ""] = repository.split("/");
  const found = await ctx.api.pulls(
    repository,
    "open",
    { limit: 1, page: 1 },
    `${owner}:${ctx.branch}`,
  );
  const first = found.items[0];
  if (!first)
    throw new NoPullRequest(
      `No open pull request for branch ${ctx.branch} in ${repository}; pass number.`,
    );
  return first.number;
}

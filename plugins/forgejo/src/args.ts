import { ForgejoError, type Forgejo, type Page, type Repository } from "./api.ts";
import { REPOSITORY, type Configuration } from "./config.ts";
import { MAX_ROWS } from "./render.ts";

export type Args = Readonly<Record<string, unknown>>;
export interface ToolContext {
  readonly api: Forgejo;
  readonly config: Configuration;
  /** Repository used when a call names none. */
  readonly fallback: string | undefined;
  /** Branch the workspace is on, for tools that default to its pull request. */
  readonly branch: string | undefined;
  /** The commit HEAD points at, for the status of the checkout. */
  readonly head: string | undefined;
}

export function repositoryOf(args: Args, fallback: string | undefined): Repository {
  const named = args["repository"];
  const value = named === undefined ? fallback : named;
  if (typeof value !== "string" || !REPOSITORY.test(value))
    throw new ForgejoError(
      "No repository: pass repository as owner/name, set it in the package settings, or run in a checkout whose origin is on the configured Forgejo host.",
    );
  return value as Repository;
}
export const integer = (args: Args, key: string): number => {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new ForgejoError(`${key} must be a positive integer`);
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
    throw new ForgejoError(`${key} must be one of ${allowed.join(", ")}`);
  return value;
};
export const string = (args: Args, key: string): string | undefined => {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};
export const page = (args: Args, config: Configuration): Page => ({
  limit: Math.min(optional(args, "limit") ?? config.pageSize, MAX_ROWS),
  page: optional(args, "page") ?? 1,
});

/** The open pull request of the workspace's branch: Forgejo cannot filter by head, so the open list is searched. */
export async function branchPull(
  api: Forgejo,
  repository: Repository,
  branch: string | undefined,
): Promise<number> {
  if (branch === undefined)
    throw new ForgejoError("No pull request number given and the workspace is not on a branch.");
  const open = await api.pulls(repository, "open", { limit: 50, page: 1 });
  const found = open.items.find((entry) => entry.head === branch);
  if (!found)
    throw new ForgejoError(
      `No open pull request for branch ${branch} in ${repository}; pass number.`,
    );
  return found.number;
}

/** The number a call names, else the open pull request of the workspace's branch. */
export async function pullNumber(
  args: Args,
  ctx: ToolContext,
  repository: Repository,
): Promise<number> {
  return args["number"] === undefined
    ? branchPull(ctx.api, repository, ctx.branch)
    : integer(args, "number");
}

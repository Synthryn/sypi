import { ForgejoError, type Repository } from "./api.ts";
import { integer, pullNumber, type Args, type ToolContext } from "./args.ts";
import { MERGE_METHODS } from "./config.ts";
import { clip } from "./render.ts";

export const WRITES = [
  "forgejo.pr.create",
  "forgejo.pr.comment",
  "forgejo.pr.merge",
  "forgejo.issue.create",
  "forgejo.issue.comment",
  "forgejo.run.rerun",
];

/** What the user is asked to approve: nothing leaves until they press Post. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  /** The one request Post sends. */
  readonly url: string;
  readonly payload: Record<string, unknown>;
  /** What the panel shows afterwards; id 0 means the number the server answered with. */
  readonly next: { kind: "pull" | "issue" | "run"; id: number };
}

const text = (args: Args, key: string, required: boolean): string => {
  const value = args[key];
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || (required && value === ""))
    throw new ForgejoError(`${key} is required`);
  return value;
};

/** Label names to the ids Forgejo's create-issue call takes. */
async function labelIds(
  ctx: ToolContext,
  repository: Repository,
  names: unknown,
): Promise<number[]> {
  if (names === undefined) return [];
  if (!Array.isArray(names) || names.some((name) => typeof name !== "string"))
    throw new ForgejoError("labels must be a list of names");
  if (names.length === 0) return [];
  const known = (await ctx.api.labels(repository)).items;
  const ids = names.map((name: string) => known.find((entry) => entry.name === name)?.id);
  const missing = names.filter((_, at) => ids[at] === undefined);
  if (missing.length > 0)
    throw new ForgejoError(
      `Unknown label ${missing.join(", ")}; the repository has ${known.map((entry) => entry.name).join(", ") || "none"}.`,
    );
  return ids as number[];
}

async function describeMerge(
  args: Args,
  ctx: ToolContext,
  repository: Repository,
): Promise<Staged> {
  const number = await pullNumber(args, ctx, repository);
  const { pull } = await ctx.api.pull(repository, number);
  if (pull.state !== "open")
    throw new ForgejoError(`#${number} is ${pull.state}; only an open pull request merges.`);
  if (pull.mergeable === false)
    throw new ForgejoError(`#${number} has conflicts with ${pull.base}; resolve them first.`);
  const method = args["method"] ?? ctx.config.mergeMethod;
  if (typeof method !== "string" || !(MERGE_METHODS as readonly string[]).includes(method))
    throw new ForgejoError(`method must be one of ${MERGE_METHODS.join(", ")}`);
  const checks = pull.headSha
    ? await ctx.api.checks(repository, pull.headSha).catch(() => null)
    : null;
  const title = text(args, "title", false);
  const message = text(args, "message", false);
  const deleteBranch =
    typeof args["deleteBranch"] === "boolean" ? args["deleteBranch"] : ctx.config.deleteBranch;
  return {
    action: `Merge pull request #${number}`,
    target: `${repository}#${number}: ${pull.head} → ${pull.base}`,
    preview: [
      clip(pull.title, 200),
      `Method: ${method}${deleteBranch ? ", then delete the branch" : ""}`,
      `Checks: ${checks?.state ?? "none reported"}`,
      ...(title ? [`Commit title: ${title}`] : []),
      ...(message ? [`Commit message: ${message}`] : []),
    ].join("\n"),
    url: ctx.api.apiUrl(repository, `/pulls/${number}/merge`),
    payload: {
      Do: method,
      delete_branch_after_merge: deleteBranch,
      ...(pull.headSha ? { head_commit_id: pull.headSha } : {}),
      ...(title ? { MergeTitleField: title } : {}),
      ...(message ? { MergeMessageField: message } : {}),
    },
    next: { kind: "pull", id: number },
  };
}

export async function describeWrite(
  tool: string,
  args: Args,
  repository: Repository,
  ctx: ToolContext,
): Promise<Staged> {
  const { api } = ctx;
  if (tool === "forgejo.pr.merge") return describeMerge(args, ctx, repository);
  if (tool === "forgejo.run.rerun") {
    const id = integer(args, "runId");
    const { run } = await api.run(repository, id);
    return {
      action: `Re-run Actions run ${id}`,
      target: `${repository} run ${id}`,
      preview: `${clip(run.title || run.workflow, 200)}\nWas: ${run.status} on ${run.branch || "?"}`,
      url: api.apiUrl(repository, `/actions/runs/${id}/rerun`),
      payload: {},
      next: { kind: "run", id },
    };
  }
  if (tool === "forgejo.issue.create") {
    const title = text(args, "title", true);
    const body = text(args, "body", false);
    const labels = await labelIds(ctx, repository, args["labels"]);
    const names = Array.isArray(args["labels"]) ? (args["labels"] as string[]) : [];
    return {
      action: "Create issue",
      target: repository,
      preview: `${title}${body ? `\n\n${body}` : ""}${names.length > 0 ? `\n\nLabels: ${names.join(", ")}` : ""}`,
      url: api.apiUrl(repository, "/issues"),
      payload: { title, body, ...(labels.length > 0 ? { labels } : {}) },
      next: { kind: "issue", id: 0 },
    };
  }
  if (tool === "forgejo.pr.create") {
    const head = typeof args["head"] === "string" ? args["head"] : ctx.branch;
    if (!head)
      throw new ForgejoError("No head branch: the workspace is not on a branch; pass head.");
    const base =
      typeof args["base"] === "string"
        ? args["base"]
        : (await api.repository(repository)).repo.defaultBranch;
    if (!base) throw new ForgejoError("The default branch is unknown; pass base.");
    const title = text(args, "title", true);
    const body = text(args, "body", false);
    return {
      action: "Create pull request",
      target: `${repository}: ${head} → ${base}`,
      preview: `${title}${body ? `\n\n${body}` : ""}`,
      url: api.apiUrl(repository, "/pulls"),
      payload: { title, head, base, body },
      next: { kind: "pull", id: 0 },
    };
  }
  const isPull = tool === "forgejo.pr.comment";
  const number = isPull ? await pullNumber(args, ctx, repository) : integer(args, "number");
  return {
    action: `Comment on ${isPull ? "pull request" : "issue"} #${number}`,
    target: `${repository}#${number}`,
    preview: text(args, "body", true),
    // Forgejo posts pull request comments through the issue endpoint.
    url: api.apiUrl(repository, `/issues/${number}/comments`),
    payload: { body: text(args, "body", true) },
    next: { kind: isPull ? "pull" : "issue", id: number },
  };
}

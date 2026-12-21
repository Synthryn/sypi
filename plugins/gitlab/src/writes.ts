import { GitlabError, type Gitlab } from "./api.ts";
import { type Item, type Job } from "./models.ts";
import { mark, str, type Args } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  /** Where it goes and how: the project, the thing and the request. */
  readonly target: string;
  /** Exactly the text that is sent, or what the request does. */
  readonly preview: string;
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: Gitlab) => Promise<string>;
}
export const WRITES = ["gitlab_comment", "gitlab_mr_create"];
/** The longest comment the plugin sends; the host takes a request body of 16 KiB, JSON escapes included. */
export const MAX_BODY = 8000;
const BODY_BYTES = 15_000;

/** A comment on a merge request or an issue, after looking the thing up so the card names it. */
export async function describeComment(
  api: Gitlab,
  project: string,
  kind: Item["kind"],
  iid: number,
  body: string,
  base: string,
): Promise<Staged> {
  const text = body.trim();
  if (text === "") throw new GitlabError("body is required");
  if (text.length > MAX_BODY)
    throw new GitlabError(
      `The comment is ${text.length} characters; the limit is ${MAX_BODY}. Shorten it.`,
    );
  if (Buffer.byteLength(JSON.stringify({ body: text })) > BODY_BYTES)
    throw new GitlabError("The comment is too long to send once encoded; shorten it.");
  const { found } = await api.item(project, kind, iid);
  const route = kind === "issue" ? "issues" : "merge_requests";
  return {
    action: `Comment on ${mark(kind, iid)}`,
    target: `${project} · ${mark(kind, iid)} ${clipLine(found.title, 120)} · POST ${base}/projects/…/${route}/${iid}/notes`,
    // The exact text GitLab will receive, not a summary.
    preview: text,
    run: async (client) => {
      const id = await client.comment(project, kind, iid, text);
      return `commented on ${mark(kind, iid)}${id > 0 ? ` (note ${id})` : ""}`;
    },
  };
}

/** Running a failed job again. */
export function describeRetry(project: string, pipeline: number, found: Job, base: string): Staged {
  if (found.status !== "failed")
    throw new GitlabError(`Job ${found.id} is ${found.status}; only a failed job is retried.`);
  return {
    action: `Retry job ${found.name}`,
    target: `${project} · pipeline #${pipeline} · POST ${base}/projects/…/jobs/${found.id}/retry`,
    preview: `Run job ${found.id} “${found.name}” (stage ${found.stage}) again.`,
    run: async (client) => {
      const again = await client.retry(project, found.id);
      return `retrying ${found.name}${again ? ` as job ${again.id}` : ""}`;
    },
  };
}

/** What a merge request needs from the workspace: its branch, its origin project, and a way to run git there. */
export interface Checkout {
  readonly branch: string | undefined;
  readonly origin: () => string | undefined;
  readonly git: (argv: readonly string[]) => Promise<{ ok: boolean; text: string }>;
}
/** A branch name safe as one argv word: no leading dash, no spaces or git-special characters. */
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}$/u;
const DRAFT = /^(?:draft:|\[draft\]|\(draft\))/iu;

const branchName = (value: string | undefined, what: string): string | undefined => {
  if (value === undefined) return undefined;
  if (!BRANCH.test(value) || value.includes("..") || value.endsWith("/") || value.endsWith(".lock"))
    throw new GitlabError(`${what} is not a usable branch name.`);
  return value;
};

/** A merge request from a branch; when the branch is not on the remote the card pushes it first. */
export async function describeMergeRequest(
  args: Args,
  api: Gitlab,
  project: string,
  base: string,
  checkout: Checkout,
): Promise<Staged> {
  const title = (str(args, "title") ?? "").trim();
  if (title === "") throw new GitlabError("title is required");
  const description = (str(args, "description") ?? "").trim();
  if (description.length > MAX_BODY)
    throw new GitlabError(
      `The description is ${description.length} characters; the limit is ${MAX_BODY}. Shorten it.`,
    );
  const source = branchName(str(args, "source") ?? checkout.branch, "source");
  if (!source)
    throw new GitlabError("No source branch: the workspace is not on a branch; pass source.");
  const target = branchName(str(args, "target"), "target") ?? (await api.defaultBranch(project));
  if (!target) throw new GitlabError("The default branch is unknown; pass target.");
  if (source === target)
    throw new GitlabError(`source and target are both ${source}; there is nothing to merge.`);
  const draft = args["draft"] === true;
  const payload = {
    source_branch: source,
    target_branch: target,
    title: draft && !DRAFT.test(title) ? `Draft: ${title}` : title,
    ...(description ? { description } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(payload)) > BODY_BYTES)
    throw new GitlabError("The merge request is too long to send once encoded; shorten it.");
  const push = (await api.hasBranch(project, source))
    ? undefined
    : (["push", "-u", "origin", source] as const);
  if (push && checkout.origin() !== project)
    throw new GitlabError(
      `${source} is not on ${project} and this checkout's origin is not that project, so it cannot be pushed; push it yourself or pass a branch that exists there.`,
    );
  return {
    action: draft ? "Create draft merge request" : "Create merge request",
    target: `${project} · ${source} → ${target} · POST ${base}/projects/…/merge_requests`,
    preview: [
      ...(push ? [`First run: git ${push.join(" ")}`] : []),
      payload.title,
      ...(description ? [description] : []),
    ].join("\n\n"),
    run: async (client) => {
      if (push) {
        // The checkout may have been repointed since the card was shown.
        if (checkout.origin() !== project)
          throw new GitlabError("This checkout's origin changed; nothing was run or sent.");
        const pushed = await checkout.git(push);
        if (!pushed.ok)
          throw new GitlabError(`git push failed, so no merge request was created: ${pushed.text}`);
      }
      const made = await client.createMergeRequest(project, payload);
      return `${push ? `pushed ${source}; ` : ""}created ${made.iid > 0 ? mark("merge_request", made.iid) : "the merge request"}${made.url ? ` ${made.url}` : ""}`;
    },
  };
}

export async function describeWrite(
  tool: string,
  args: Args,
  api: Gitlab,
  project: string,
  base: string,
  checkout: Checkout,
): Promise<Staged> {
  if (tool === "gitlab_mr_create") return describeMergeRequest(args, api, project, base, checkout);
  if (tool !== "gitlab_comment") throw new GitlabError(`Unknown tool ${tool}`);
  const kind = str(args, "kind");
  if (kind !== "merge_request" && kind !== "issue")
    throw new GitlabError("kind is merge_request or issue");
  const number = args["number"];
  if (!Number.isSafeInteger(number) || (number as number) < 1)
    throw new GitlabError("number must be a positive whole number");
  return describeComment(api, project, kind, number as number, str(args, "body") ?? "", base);
}

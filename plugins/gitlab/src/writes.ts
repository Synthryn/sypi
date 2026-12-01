import { GitlabError, type Gitlab } from "./api.ts";
import { type Item, type Job } from "./models.ts";
import { mark, str, type Args } from "./tools.ts";
import { clipLine } from "sypi/sdk/host";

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
export const WRITES = ["gitlab_comment"];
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

export function describeWrite(
  tool: string,
  args: Args,
  api: Gitlab,
  project: string,
  base: string,
): Promise<Staged> {
  if (tool !== "gitlab_comment") throw new GitlabError(`Unknown tool ${tool}`);
  const kind = str(args, "kind");
  if (kind !== "merge_request" && kind !== "issue")
    throw new GitlabError("kind is merge_request or issue");
  const number = args["number"];
  if (!Number.isSafeInteger(number) || (number as number) < 1)
    throw new GitlabError("number must be a positive whole number");
  return describeComment(api, project, kind, number as number, str(args, "body") ?? "", base);
}

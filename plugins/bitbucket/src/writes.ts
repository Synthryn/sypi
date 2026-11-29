import { BitbucketError, mergeBody, rerunBody, type Bitbucket, type MergeOptions } from "./api.ts";
import { clip, type Pipeline, type Pull } from "./models.ts";
import { integer, str, type Args } from "./tools.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  /** What it acts on: the repository and the pull request or pipeline. */
  readonly target: string;
  /** The exact request: the method and the whole URL. */
  readonly request: string;
  /** Exactly the text or body that is sent, or what the request does. */
  readonly preview: string;
  /** Sends exactly what the card shows; returns what happened, in words. */
  readonly run: (api: Bitbucket) => Promise<string>;
}
export const WRITES = ["bitbucket_update"];
export const ACTIONS = ["approve", "unapprove", "comment", "merge", "rerun_pipeline"] as const;
export const STRATEGIES = [
  "merge_commit",
  "squash",
  "fast_forward",
  "squash_fast_forward",
  "rebase_fast_forward",
  "rebase_merge",
];
/** The longest comment the plugin sends; the host takes a request body of 16 KiB, JSON escapes included. */
export const MAX_BODY = 8000;
const BODY_BYTES = 15_000;

const label = (found: Pull) => `#${found.id} ${clip(found.title, 120)}`;
const route = (base: string, repo: string, rest: string) => `${base}/repositories/${repo}/${rest}`;

/** The pull request a change is about, looked up first so a wrong number fails before any card. */
async function open(api: Bitbucket, repo: string, id: number): Promise<Pull> {
  const { found } = await api.pull(repo, id);
  if (found.state !== "open")
    throw new BitbucketError(`Pull request #${id} is ${found.state}; only an open one changes.`);
  return found;
}

/** Approving or withdrawing one's approval of an open pull request. */
export async function describeApproval(
  api: Bitbucket,
  repo: string,
  id: number,
  undo: boolean,
  base: string,
): Promise<Staged> {
  const found = await open(api, repo, id);
  return {
    action: `${undo ? "Unapprove" : "Approve"} #${id}`,
    target: `${repo} · ${label(found)}`,
    request: `${undo ? "DELETE" : "POST"} ${route(base, repo, `pullrequests/${id}/approve`)}`,
    preview: undo
      ? `Withdraw your approval of “${clip(found.title, 120)}”. No body.`
      : `Approve “${clip(found.title, 120)}” as the connected account. No body.`,
    run: async (client) => {
      await (undo ? client.unapprove(repo, id) : client.approve(repo, id));
      return undo ? `unapproved #${id}` : `approved #${id}`;
    },
  };
}

/** A comment on a pull request. */
export async function describeComment(
  api: Bitbucket,
  repo: string,
  id: number,
  body: string,
  base: string,
): Promise<Staged> {
  const text = body.trim();
  if (text === "") throw new BitbucketError("body is required");
  if (text.length > MAX_BODY)
    throw new BitbucketError(
      `The comment is ${text.length} characters; the limit is ${MAX_BODY}. Shorten it.`,
    );
  if (Buffer.byteLength(JSON.stringify({ content: { raw: text } })) > BODY_BYTES)
    throw new BitbucketError("The comment is too long to send once encoded; shorten it.");
  const { found } = await api.pull(repo, id);
  return {
    action: `Comment on #${id}`,
    target: `${repo} · ${label(found)}`,
    request: `POST ${route(base, repo, `pullrequests/${id}/comments`)}`,
    // The exact text Bitbucket will receive, not a summary.
    preview: text,
    run: async (client) => {
      const made = await client.comment(repo, id, text);
      return `commented on #${id}${made > 0 ? ` (comment ${made})` : ""}`;
    },
  };
}

/** Merging an open pull request. */
export async function describeMerge(
  api: Bitbucket,
  repo: string,
  id: number,
  options: MergeOptions,
  base: string,
): Promise<Staged> {
  const found = await open(api, repo, id);
  const body = mergeBody(options);
  return {
    action: `Merge #${id}`,
    target: `${repo} · ${label(found)} · ${found.source} → ${found.destination}`,
    request: `POST ${route(base, repo, `pullrequests/${id}/merge`)}`,
    preview:
      body === undefined
        ? `Merge “${clip(found.title, 120)}” into ${found.destination} with the repository's default strategy. No body.`
        : JSON.stringify(body),
    run: async (client) => {
      await client.merge(repo, id, options);
      return `merged #${id}`;
    },
  };
}

/** Starting a pipeline again on the same branch or tag and commit. */
export function describeRerun(repo: string, again: Pipeline, base: string): Staged {
  if (again.ref === "" || (again.refType !== "branch" && again.refType !== "tag"))
    throw new BitbucketError(
      `Pipeline ${again.id} did not run on a branch or tag, so it cannot be run again.`,
    );
  return {
    action: `Rerun pipeline #${again.id}`,
    target: `${repo} · pipeline #${again.id} · ${again.refType} ${again.ref}`,
    request: `POST ${route(base, repo, "pipelines/")}`,
    preview: JSON.stringify(rerunBody(again)),
    run: async (client) => {
      const made = await client.rerun(repo, again);
      return `started pipeline${made ? ` #${made.id}` : ""} on ${again.ref}`;
    },
  };
}

/** What `bitbucket_update` stages, after checking its arguments and looking the target up. */
export async function describeWrite(
  args: Args,
  api: Bitbucket,
  repo: string,
  base: string,
): Promise<Staged> {
  const action = str(args, "action");
  const id = integer(args, "number");
  if (!ACTIONS.some((known) => known === action))
    throw new BitbucketError(`action is one of ${ACTIONS.join(", ")}`);
  if (id === undefined) throw new BitbucketError("number is required");
  switch (action) {
    case "approve":
    case "unapprove":
      return describeApproval(api, repo, id, action === "unapprove", base);
    case "comment":
      return describeComment(api, repo, id, str(args, "body") ?? "", base);
    case "merge": {
      const strategy = str(args, "strategy");
      if (strategy !== undefined && !STRATEGIES.includes(strategy))
        throw new BitbucketError(`strategy is one of ${STRATEGIES.join(", ")}`);
      const closeSource = args["close_source_branch"];
      if (closeSource !== undefined && typeof closeSource !== "boolean")
        throw new BitbucketError("close_source_branch must be true or false");
      return describeMerge(api, repo, id, { strategy, closeSource }, base);
    }
    default:
      return describeRerun(repo, await api.pipelineNumbered(repo, id), base);
  }
}

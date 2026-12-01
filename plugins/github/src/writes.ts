import type { Repository } from "./api.ts";
import { GithubError } from "./http.ts";
import { integer, pullNumber, type ToolContext } from "./args.ts";
import { clipLine } from "sypi/sdk/host";

export const WRITES = [
  "github.issue.create",
  "github.issue.comment",
  "github.pr.comment",
  "github.pr.create",
  "github.pr.review",
];

type Args = Readonly<Record<string, unknown>>;
/** What the user is asked to approve: nothing leaves until they press Post. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  /** API path of the one request Post sends. */
  readonly path: string;
  readonly payload: Record<string, unknown>;
}

const text = (args: Args, key: string, required: boolean): string => {
  const value = args[key];
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || (required && value === ""))
    throw new GithubError(`${key} is required`);
  return value;
};
const EVENTS = ["COMMENT", "APPROVE", "REQUEST_CHANGES"];
const EVENT_LABEL: Record<string, string> = {
  COMMENT: "Review comment",
  APPROVE: "Approve",
  REQUEST_CHANGES: "Request changes on",
};

function reviewComments(args: Args) {
  const raw = args["comments"] ?? [];
  if (!Array.isArray(raw) || raw.length > 30)
    throw new GithubError("comments must be a list of at most 30");
  return raw.map((entry: unknown) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const { path, line, body } = item;
    if (typeof path !== "string" || path === "" || typeof body !== "string" || body === "")
      throw new GithubError("each review comment needs a path and a body");
    if (!Number.isSafeInteger(line) || (line as number) < 1)
      throw new GithubError("each review comment needs a line of the new file");
    return { path, line: line as number, side: "RIGHT", body };
  });
}

export async function describeWrite(
  tool: string,
  args: Args,
  repository: Repository,
  ctx: ToolContext,
): Promise<Staged> {
  const { api } = ctx;
  if (tool === "github.issue.create") {
    const title = text(args, "title", true);
    const body = text(args, "body", false);
    const labels = args["labels"];
    if (
      labels !== undefined &&
      (!Array.isArray(labels) || labels.some((l) => typeof l !== "string"))
    )
      throw new GithubError("labels must be a list of names");
    return {
      action: "Create issue",
      target: repository,
      preview: `${title}${body ? `\n\n${body}` : ""}${Array.isArray(labels) && labels.length > 0 ? `\n\nLabels: ${labels.join(", ")}` : ""}`,
      path: api.postPath(repository, "/issues"),
      payload: { title, body, ...(Array.isArray(labels) && labels.length > 0 ? { labels } : {}) },
    };
  }
  if (tool === "github.pr.create") {
    const head = typeof args["head"] === "string" ? args["head"] : ctx.branch;
    if (!head)
      throw new GithubError("No head branch: the workspace is not on a branch; pass head.");
    const base =
      typeof args["base"] === "string"
        ? args["base"]
        : (await api.repository(repository)).repo.defaultBranch;
    if (!base) throw new GithubError("The default branch is unknown; pass base.");
    const title = text(args, "title", true);
    const body = text(args, "body", false);
    const draft = args["draft"] === true;
    return {
      action: draft ? "Create draft pull request" : "Create pull request",
      target: `${repository}: ${head} → ${base}`,
      preview: `${title}${body ? `\n\n${body}` : ""}`,
      path: api.postPath(repository, "/pulls"),
      payload: { title, head, base, body, ...(draft ? { draft } : {}) },
    };
  }
  const number =
    tool === "github.issue.comment"
      ? integer(args, "number")
      : await pullNumber(args, ctx, repository);
  if (tool === "github.pr.review") {
    const event = typeof args["event"] === "string" ? args["event"] : "COMMENT";
    if (!EVENTS.includes(event)) throw new GithubError(`event must be one of ${EVENTS.join(", ")}`);
    const body = text(args, "body", false);
    const comments = reviewComments(args);
    if (body === "" && comments.length === 0 && event !== "APPROVE")
      throw new GithubError("A review needs a body or comments");
    return {
      action: `${EVENT_LABEL[event]} pull request #${number}`,
      target: `${repository}#${number}`,
      preview:
        [body, ...comments.map((c) => `${c.path}:${c.line}  ${clipLine(c.body, 300)}`)]
          .filter((part) => part)
          .join("\n\n") || event,
      path: api.postPath(repository, `/pulls/${number}/reviews`),
      payload: { event, ...(body ? { body } : {}), ...(comments.length > 0 ? { comments } : {}) },
    };
  }
  const body = text(args, "body", true);
  return {
    action: `Comment on ${tool === "github.pr.comment" ? "pull request" : "issue"} #${number}`,
    target: `${repository}#${number}`,
    preview: body,
    // GitHub posts pull request comments through the issue endpoint.
    path: api.postPath(repository, `/issues/${number}/comments`),
    payload: { body },
  };
}

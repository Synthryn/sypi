import type { Repository } from "./api.ts";
import { GithubError } from "./http.ts";
import { integer, pullNumber, type ToolContext } from "./args.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export const WRITES = [
  "github.pr.update",
  "github.pr.checkout",
  "github.pr.merge",
  "github.issue.create",
  "github.issue.comment",
  "github.pr.comment",
  "github.pr.create",
  "github.pr.review",
];

type Args = Readonly<Record<string, unknown>>;
/** One thing Post does: an API request, or the git checkout of a pull request (argv arrays, no shell). */
export type Step =
  | {
      readonly kind: "http";
      readonly method: "POST" | "PATCH" | "PUT";
      readonly path: string;
      readonly payload: Record<string, unknown>;
    }
  | { readonly kind: "checkout"; readonly number: number; readonly repository: Repository };
const post = (path: string, payload: Record<string, unknown>): Step => ({
  kind: "http",
  method: "POST",
  path,
  payload,
});
/** What the user is asked to approve: nothing leaves or changes until they press Post. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  /** Run in order by Post; the first failure stops the rest. */
  readonly steps: readonly Step[];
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

const names = (args: Args, key: string): string[] | undefined => {
  const value = args[key];
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 30 ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > 100)
  )
    throw new GithubError(`${key} must be a list of 1 to 30 names`);
  return value as string[];
};

/** Title, body, base and state go in one PATCH; reviewers and labels are their own requests. */
async function describeUpdate(
  args: Args,
  repository: Repository,
  ctx: ToolContext,
): Promise<Staged> {
  const number = await pullNumber(args, ctx, repository);
  const state = args["state"];
  if (state !== undefined && state !== "open" && state !== "closed")
    throw new GithubError("state must be open or closed");
  const fields: Record<string, unknown> = {
    ...(args["title"] === undefined ? {} : { title: text(args, "title", true) }),
    ...(args["body"] === undefined ? {} : { body: text(args, "body", false) }),
    ...(args["base"] === undefined ? {} : { base: text(args, "base", true) }),
    ...(state === undefined ? {} : { state }),
  };
  const reviewers = names(args, "reviewers");
  const labels = names(args, "labels");
  const { api } = ctx;
  const steps: Step[] = [
    ...(Object.keys(fields).length === 0
      ? []
      : [
          {
            kind: "http" as const,
            method: "PATCH" as const,
            path: api.postPath(repository, `/pulls/${number}`),
            payload: fields,
          },
        ]),
    ...(reviewers
      ? [post(api.postPath(repository, `/pulls/${number}/requested_reviewers`), { reviewers })]
      : []),
    ...(labels ? [post(api.postPath(repository, `/issues/${number}/labels`), { labels })] : []),
  ];
  if (steps.length === 0)
    throw new GithubError("Nothing to update: pass title, body, base, state, reviewers or labels.");
  return {
    action: `Update pull request #${number}`,
    target: `${repository}#${number}`,
    preview: [
      ...Object.entries(fields).map(([key, value]) => `${key}: ${String(value)}`),
      ...(reviewers ? [`request review from: ${reviewers.join(", ")}`] : []),
      ...(labels ? [`add labels: ${labels.join(", ")}`] : []),
    ].join("\n"),
    steps,
  };
}

/** Fetches the pull request head into a local pr-N branch and switches to it; push is never part of it (see checkoutPullRequest). */
async function describeCheckout(
  args: Args,
  repository: Repository,
  ctx: ToolContext,
): Promise<Staged> {
  if (ctx.origin !== repository)
    throw new GithubError(
      `This checkout's origin is ${ctx.origin ?? "not on the configured GitHub host"}, not ${repository}; run the checkout in a clone of ${repository}.`,
    );
  const number = await pullNumber(args, ctx, repository);
  const preview = [
    `${ctx.gitCommand} fetch origin +refs/pull/${number}/head:refs/sypi/pr-${number}-fetched`,
    `then create pr-${number} at the fetched head, or move it there only when that loses no local commit or change, and ${ctx.gitCommand} checkout pr-${number}`,
  ].join("\n");
  return {
    action: `Check out pull request #${number}`,
    target: `${repository}#${number}`,
    preview,
    steps: [{ kind: "checkout", number, repository }],
  };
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
      steps: [
        post(api.postPath(repository, "/issues"), {
          title,
          body,
          ...(Array.isArray(labels) && labels.length > 0 ? { labels } : {}),
        }),
      ],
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
      steps: [
        post(api.postPath(repository, "/pulls"), {
          title,
          head,
          base,
          body,
          ...(draft ? { draft } : {}),
        }),
      ],
    };
  }
  if (tool === "github.pr.merge") {
    const number = await pullNumber(args, ctx, repository);
    const method = args["method"] ?? "merge";
    if (method !== "merge" && method !== "squash" && method !== "rebase")
      throw new GithubError("method must be merge, squash or rebase");
    const commitTitle = args["commitTitle"] === undefined ? "" : text(args, "commitTitle", true);
    const commitMessage = text(args, "commitMessage", false);
    return {
      action: `Merge pull request #${number}`,
      target: `${repository}#${number}`,
      preview: [
        `method: ${method}`,
        ...(commitTitle ? [`title: ${commitTitle}`] : []),
        commitMessage,
      ]
        .filter((part) => part)
        .join("\n"),
      steps: [
        {
          kind: "http",
          method: "PUT",
          path: api.postPath(repository, `/pulls/${number}/merge`),
          payload: {
            merge_method: method,
            ...(commitTitle ? { commit_title: commitTitle } : {}),
            ...(commitMessage ? { commit_message: commitMessage } : {}),
          },
        },
      ],
    };
  }
  if (tool === "github.pr.update") return describeUpdate(args, repository, ctx);
  if (tool === "github.pr.checkout") return describeCheckout(args, repository, ctx);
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
      steps: [
        post(api.postPath(repository, `/pulls/${number}/reviews`), {
          event,
          ...(body ? { body } : {}),
          ...(comments.length > 0 ? { comments } : {}),
        }),
      ],
    };
  }
  const body = text(args, "body", true);
  return {
    action: `Comment on ${tool === "github.pr.comment" ? "pull request" : "issue"} #${number}`,
    target: `${repository}#${number}`,
    preview: body,
    // GitHub posts pull request comments through the issue endpoint.
    steps: [post(api.postPath(repository, `/issues/${number}/comments`), { body })],
  };
}

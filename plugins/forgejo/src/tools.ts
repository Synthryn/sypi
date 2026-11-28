import { ForgejoError } from "./api.ts";
import {
  integer,
  optional,
  page,
  pullNumber,
  repositoryOf,
  string,
  word,
  type Args,
  type ToolContext,
} from "./args.ts";
import { loadIssue, loadPull, loadRun } from "./load.ts";
import type { Screen } from "./screens.ts";
import {
  checkRows,
  checkSummary,
  clip,
  commentRows,
  fileRows,
  finish,
  issueRows,
  jobRows,
  known,
  logText,
  pullRows,
  reading,
  reviewRows,
  runLabel,
  runRows,
  TEXT_BYTES,
} from "./render.ts";

export interface ToolResult {
  readonly output: object;
  /** What the session panel shows once the tool has run, when the result has a card. */
  readonly screen?: Screen;
}

export async function readTool(tool: string, args: Args, ctx: ToolContext): Promise<ToolResult> {
  const { api, config } = ctx;
  const repository = repositoryOf(args, ctx.fallback);
  switch (tool) {
    case "forgejo.repo.view": {
      const { repo, truncated } = await api.repository(repository);
      return {
        output: finish(
          reading("repository", repository, {
            summary: clip(repo.description, 500),
            meta: known({
              "default branch": repo.defaultBranch,
              visibility: repo.private === null ? undefined : repo.private ? "private" : "public",
              stars: repo.stars === null ? undefined : String(repo.stars),
              forks: repo.forks === null ? undefined : String(repo.forks),
              "open issues": repo.openIssues === null ? undefined : String(repo.openIssues),
              "open pull requests": repo.openPulls === null ? undefined : String(repo.openPulls),
              archived: repo.archived ? "yes" : undefined,
              url: repo.url,
            }),
            truncated,
          }),
        ),
      };
    }
    case "forgejo.pr.list": {
      const { items, truncated } = await api.pulls(
        repository,
        word(args, "state", ["open", "closed", "all"], "open"),
        page(args, config),
      );
      return {
        output: finish(
          reading("table", repository, {
            summary: `${items.length} pull requests`,
            ...pullRows(items),
            truncated,
          }),
        ),
      };
    }
    case "forgejo.pr.view": {
      const number = await pullNumber(args, ctx, repository);
      const data = await loadPull(ctx, repository, number);
      const { pull, checks } = data;
      return {
        output: finish(
          reading("pull", repository, {
            path: `#${number}`,
            summary: `#${number} ${clip(pull.title, 300)}`,
            meta: known({
              state: pull.state,
              author: pull.author,
              branches: `${pull.head} → ${pull.base}`,
              changes:
                pull.additions === null
                  ? undefined
                  : `+${pull.additions} −${pull.deletions} in ${pull.changedFiles} files`,
              mergeable: pull.mergeable === null ? undefined : pull.mergeable ? "yes" : "conflicts",
              comments: pull.comments === null ? undefined : String(pull.comments),
              labels: pull.labels.join(", "),
              checks: checks && checkSummary(checks.state, checks.checks),
              head: pull.headSha,
              url: pull.url,
            }),
            ...fileRows(data.files),
            text: clip(pull.body, 2000),
            truncated: data.truncated,
            notes: data.notes,
          }),
        ),
        screen: { kind: "pull", data },
      };
    }
    case "forgejo.pr.files": {
      const number = await pullNumber(args, ctx, repository);
      const { items, truncated } = await api.files(repository, number, page(args, config));
      return {
        output: finish(
          reading("table", repository, {
            path: `#${number}`,
            summary: `${items.length} changed files in #${number}`,
            ...fileRows(items),
            truncated,
          }),
        ),
      };
    }
    case "forgejo.pr.diff": {
      const number = await pullNumber(args, ctx, repository);
      const { diff, truncated } = await api.diff(repository, number);
      return {
        output: finish(
          reading("diff", repository, {
            path: `#${number}`,
            summary: `Diff of #${number}`,
            text: diff.slice(0, TEXT_BYTES),
            truncated: truncated || diff.length > TEXT_BYTES,
          }),
        ),
      };
    }
    case "forgejo.pr.comments": {
      const number = await pullNumber(args, ctx, repository);
      const data = await loadPull(
        {
          ...ctx,
          config: { ...config, reviewComments: optional(args, "limit") ?? 20, diffFiles: 0 },
        },
        repository,
        number,
      );
      return {
        output: finish(
          reading("table", repository, {
            path: `#${number}`,
            summary: `${data.reviews.length} reviews, ${data.comments.length} inline comments on #${number}`,
            ...reviewRows(data.reviews, data.comments),
            truncated: data.truncated,
            notes: data.notes,
          }),
        ),
      };
    }
    case "forgejo.commit.status": {
      const ref = string(args, "ref") ?? ctx.head;
      if (!ref)
        throw new ForgejoError("No commit: pass ref, or run in a checkout with a HEAD commit.");
      const found = await api.checks(repository, ref);
      return {
        output: finish(
          reading("table", repository, {
            path: ref.slice(0, 12),
            summary: checkSummary(found.state, found.checks),
            ...checkRows(found.checks),
            truncated: found.truncated,
          }),
        ),
      };
    }
    case "forgejo.issue.list": {
      const { items, truncated } = await api.issues(
        repository,
        word(args, "state", ["open", "closed", "all"], "open"),
        page(args, config),
        string(args, "query"),
      );
      return {
        output: finish(
          reading("table", repository, {
            summary: `${items.length} issues`,
            ...issueRows(items),
            truncated,
          }),
        ),
      };
    }
    case "forgejo.issue.view": {
      const number = integer(args, "number");
      const data = await loadIssue(ctx, repository, number, optional(args, "page") ?? 1);
      const { issue } = data;
      return {
        output: finish(
          reading("issue", repository, {
            path: `#${number}`,
            summary: `#${number} ${clip(issue.title, 300)}`,
            meta: known({
              state: issue.state,
              author: issue.author,
              labels: issue.labels.join(", "),
              comments: issue.comments === null ? undefined : String(issue.comments),
              url: issue.url,
            }),
            ...commentRows(data.comments),
            text: clip(issue.body, 2000),
            truncated: data.truncated,
            notes: data.notes,
          }),
        ),
        screen: { kind: "issue", data },
      };
    }
    case "forgejo.run.list": {
      const { items, truncated } = await api.runs(
        repository,
        string(args, "status"),
        page(args, config),
      );
      return {
        output: finish(
          reading("table", repository, {
            summary: `${items.length} Actions runs`,
            ...runRows(items),
            truncated,
          }),
        ),
      };
    }
    case "forgejo.run.view": {
      const data = await loadRun(ctx, repository, integer(args, "runId"));
      const { run } = data;
      return {
        output: finish(
          reading("run", repository, {
            path: String(run.id),
            summary: `Run ${runLabel(run)} ${clip(run.title || run.workflow, 300)}`,
            meta: known({
              status: run.status,
              workflow: run.workflow,
              branch: run.branch,
              event: run.event,
              sha: run.sha,
              actor: run.actor,
              url: run.url,
            }),
            ...jobRows(data.jobs),
            text: data.log ? `${data.log.job.name}\n${data.log.text}` : "",
            truncated: data.truncated,
            notes: data.notes,
          }),
        ),
        screen: { kind: "run", data },
      };
    }
    case "forgejo.run.logs": {
      const jobId = integer(args, "jobId");
      const filter = string(args, "filter");
      const tail = args["tail"] !== false;
      const step = optional(args, "step");
      const { text, truncated } = await api.logs(repository, jobId, {
        ...(step === undefined ? {} : { step }),
        ...(filter === undefined ? {} : { filter }),
        tail,
      });
      const shown = logText(text, filter, tail, 400);
      return {
        output: finish(
          reading("log", repository, {
            path: String(jobId),
            summary: `Log of job ${jobId}`,
            text: shown.text,
            truncated: truncated || shown.cut,
          }),
        ),
      };
    }
    default:
      throw new ForgejoError(`Unknown tool ${tool}`);
  }
}

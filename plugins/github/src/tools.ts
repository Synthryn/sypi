import type { Repository } from "./api.ts";
import {
  finish,
  integer,
  known,
  login,
  page,
  pullNumber,
  repositoryOf,
  string,
  word,
  type Args,
  type ToolContext,
  type ToolResult,
} from "./args.ts";
import { GithubError } from "./http.ts";
import { overall } from "./models.ts";
import {
  assetRows,
  checkRows,
  checkSummary,
  commentRows,
  day,
  fileRows,
  hitRows,
  issueRows,
  pullRows,
  reading,
  releaseRows,
  reviewRows,
  runRows,
} from "./render.ts";
import { logText, pullView, runView } from "./views.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export async function readTool(tool: string, args: Args, ctx: ToolContext): Promise<ToolResult> {
  const { api } = ctx;
  if (tool === "github.search.code") {
    const query = string(args, "query");
    if (query === undefined) throw new GithubError("query is required");
    const everywhere = args["allRepositories"] === true;
    const repository = everywhere ? undefined : repositoryOf(args, ctx.fallback);
    const found = await api.searchCode(query, repository, page(args, ctx));
    return {
      output: finish(
        reading("table", repository ?? "", {
          summary: `${found.total ?? found.items.length} code matches for ${clipLine(query, 120)}`,
          ...hitRows(found.items),
          truncated: found.truncated,
        }),
      ),
    };
  }
  const repository = repositoryOf(args, ctx.fallback);
  switch (tool) {
    case "github.repo.view": {
      const { repo, truncated } = await api.repository(repository);
      return {
        output: finish(
          reading("repository", repository, {
            summary: clipLine(repo.description, 500),
            meta: known({
              "default branch": repo.defaultBranch,
              visibility: repo.private === null ? undefined : repo.private ? "private" : "public",
              stars: repo.stars === null ? undefined : String(repo.stars),
              forks: repo.forks === null ? undefined : String(repo.forks),
              "open issues and pull requests":
                repo.openIssues === null ? undefined : String(repo.openIssues),
              archived: repo.archived ? "yes" : undefined,
              url: repo.url,
            }),
            truncated,
          }),
        ),
      };
    }
    case "github.pr.list": {
      const state = word(args, "state", ["open", "closed", "all"], "open");
      const author = login(args, "author");
      const label = string(args, "label");
      const { items, truncated } =
        author === undefined && label === undefined
          ? await api.pulls(repository, state, page(args, ctx))
          : await api.searchPulls(repository, state, page(args, ctx), { author, label });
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
    case "github.pr.view":
      return pullView(args, ctx, repository);
    case "github.pr.files": {
      const number = await pullNumber(args, ctx, repository);
      const { items, truncated } = await api.files(repository, number, page(args, ctx));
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
    case "github.pr.diff": {
      const number = await pullNumber(args, ctx, repository);
      const { diff, truncated } = await api.diff(repository, number);
      return {
        output: finish(
          reading("diff", repository, {
            path: `#${number}`,
            summary: `Diff of #${number}`,
            text: diff.slice(0, 32768),
            truncated: truncated || diff.length > 32768,
          }),
        ),
      };
    }
    case "github.pr.checks": {
      const { number, checks, truncated } = await pullChecks(args, ctx, repository);
      return {
        output: finish(
          reading("table", repository, {
            path: `#${number}`,
            summary: `#${number}: ${checkSummary(overall(checks), checks)}`,
            ...checkRows(checks),
            truncated,
          }),
        ),
      };
    }
    case "github.pr.comments": {
      const number = await pullNumber(args, ctx, repository);
      const { items, truncated } = await api.reviewComments(repository, number, page(args, ctx));
      return {
        output: finish(
          reading("table", repository, {
            path: `#${number}`,
            summary: `${items.length} review comments on #${number}`,
            ...reviewRows(items),
            truncated,
          }),
        ),
      };
    }
    case "github.issue.list": {
      const { items, truncated } = await api.issues(
        repository,
        word(args, "state", ["open", "closed", "all"], "open"),
        page(args, ctx),
        {
          query: string(args, "query"),
          labels: string(args, "labels") ?? string(args, "label"),
          author: login(args, "author"),
        },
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
    case "github.issue.view": {
      const number = integer(args, "number");
      const found = await api.issue(repository, number);
      let unavailable: string | undefined;
      const comments =
        args["comments"] === 0
          ? { items: [], truncated: false }
          : await api.comments(repository, number, page(args, ctx)).catch((error) => {
              unavailable = error instanceof Error ? error.message : String(error);
              return { items: [], truncated: false };
            });
      const detail = found.issue;
      return {
        output: finish(
          reading("issue", repository, {
            path: `#${number}`,
            summary: `#${number} ${clipLine(detail.title, 300)}`,
            meta: known({
              state: detail.state,
              author: detail.author,
              labels: detail.labels.join(", "),
              comments: detail.comments === null ? undefined : String(detail.comments),
              updated: day(detail.updatedAt),
              url: detail.url,
            }),
            ...commentRows(comments.items),
            text: clipLine(detail.body, 2000),
            truncated: found.truncated || comments.truncated,
            notes:
              unavailable === undefined ? [] : [`Comments could not be loaded: ${unavailable}`],
          }),
        ),
      };
    }
    case "github.run.list": {
      const { items, truncated } = await api.runs(
        repository,
        { status: string(args, "status"), branch: string(args, "branch") },
        page(args, ctx),
      );
      return {
        output: finish(
          reading("table", repository, {
            summary: `${items.length} workflow runs`,
            ...runRows(items),
            truncated,
          }),
        ),
      };
    }
    case "github.run.view":
      return runView(args, ctx, repository);
    case "github.run.logs": {
      const jobId = integer(args, "jobId");
      const { text, truncated } = await api.logs(repository, jobId);
      const shown = logText(text, string(args, "filter"), args["tail"] !== false);
      return {
        output: {
          command: `job log ${jobId}`,
          repository,
          jobId,
          exitCode: 0,
          stdout: shown.text,
          stderr: "",
          truncated: truncated || shown.cut,
        },
      };
    }
    case "github.release.list": {
      const { items, truncated } = await api.releases(repository, page(args, ctx));
      return {
        output: finish(
          reading("table", repository, {
            summary: `${items.length} releases`,
            ...releaseRows(items),
            truncated,
          }),
        ),
      };
    }
    case "github.release.view": {
      const { release, truncated } = await api.release(repository, string(args, "tag"));
      return {
        output: finish(
          reading("release", repository, {
            path: release.tag,
            summary: `${release.tag} ${clipLine(release.name, 300)}`,
            meta: known({
              kind: release.draft ? "draft" : release.prerelease ? "pre-release" : "release",
              published: day(release.publishedAt),
              author: release.author,
              url: release.url,
            }),
            ...assetRows(release),
            text: release.body.slice(0, 4000),
            truncated,
          }),
        ),
      };
    }
    default:
      throw new GithubError(`Unknown tool ${tool}`);
  }
}

/** The checks of a pull request's head commit; the pull request defaults to the branch's. */
export async function pullChecks(args: Args, ctx: ToolContext, repository: Repository) {
  const number = await pullNumber(args, ctx, repository);
  const detail = await ctx.api.pull(repository, number);
  if (!detail.pull.headSha) throw new GithubError("The head commit was not in the response.");
  const { checks, truncated } = await ctx.api.checks(repository, detail.pull.headSha);
  return { number, checks, truncated: truncated || detail.truncated };
}

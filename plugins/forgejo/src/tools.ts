import { ForgejoError, type Forgejo, type Page, type Repository } from "./api.ts";
import { clip, pullCard, runCard, type Node } from "./cards.ts";
import { REPOSITORY } from "./config.ts";
import type { Issue, Pull, Run } from "./models.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** A card for the session panel, when the result has one. */
  readonly card?: Node;
}

/** Page sizes are modest on purpose: the destination caps each GET response and Forgejo objects are large. */
const DEFAULT_LIMIT: Readonly<Record<string, number>> = { pull: 5, issue: 5, run: 8, comment: 5 };

export function repositoryOf(args: Args, fallback: string | undefined): Repository {
  const named = args["repository"];
  const value = named === undefined ? fallback : named;
  if (typeof value !== "string" || !REPOSITORY.test(value))
    throw new ForgejoError(
      "No repository: pass repository as owner/name, set it in the package settings, or run in a checkout whose origin is on the configured Forgejo host.",
    );
  return value as Repository;
}
const integer = (args: Args, key: string): number => {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new ForgejoError(`${key} must be a positive integer`);
  return value as number;
};
const optional = (args: Args, key: string): number | undefined =>
  args[key] === undefined ? undefined : integer(args, key);
const word = (args: Args, key: string, allowed: readonly string[], fallback: string): string => {
  const value = args[key] ?? fallback;
  if (typeof value !== "string" || !allowed.includes(value))
    throw new ForgejoError(`${key} must be one of ${allowed.join(", ")}`);
  return value;
};
const page = (args: Args, kind: string): Page => ({
  limit: optional(args, "limit") ?? DEFAULT_LIMIT[kind] ?? 2,
  page: optional(args, "page") ?? 1,
});
const note = (what: string) =>
  `${what} was incomplete: the destination cut the response at its size cap, so some fields are missing.`;

const pullOutput = (pull: Pull) => ({
  number: pull.number,
  title: clip(pull.title, 500),
  state: pull.state,
  author: pull.author,
  head: pull.head,
  base: pull.base,
  url: pull.url,
  comments: pull.comments,
  labels: pull.labels.slice(0, 20),
});
const issueOutput = (issue: Issue) => ({
  number: issue.number,
  title: clip(issue.title, 500),
  state: issue.state,
  author: issue.author,
  url: issue.url,
  comments: issue.comments,
  labels: issue.labels.slice(0, 20),
});
const runOutput = (run: Run) => ({ ...run, title: clip(run.title, 500) });

export async function readTool(
  tool: string,
  args: Args,
  api: Forgejo,
  fallback: string | undefined,
): Promise<ToolResult> {
  const repository = repositoryOf(args, fallback);
  switch (tool) {
    case "forgejo.repo.view": {
      const { repo, truncated } = await api.repository(repository);
      return { output: { repo: { ...repo, description: clip(repo.description, 500) }, truncated } };
    }
    case "forgejo.pr.list": {
      const { items, truncated } = await api.pulls(
        repository,
        word(args, "state", ["open", "closed", "all"], "open"),
        page(args, "pull"),
      );
      return { output: { repository, truncated, pulls: items.slice(0, 20).map(pullOutput) } };
    }
    case "forgejo.pr.view": {
      const number = integer(args, "number");
      const notes: string[] = [];
      const detail = await api.pull(repository, number);
      if (detail.truncated) notes.push(note("The pull request"));
      const files = await api.files(repository, number, { limit: 6, page: 1 }).catch((error) => {
        notes.push(`Changed files unavailable: ${String(error)}`);
        return { items: [], truncated: false };
      });
      if (files.truncated)
        notes.push("Only the first changed files are listed; use forgejo.pr.diff.");
      const checks = detail.pull.headSha
        ? await api.checks(repository, detail.pull.headSha).catch((error) => {
            notes.push(`Checks unavailable: ${String(error)}`);
            return null;
          })
        : null;
      if (!detail.pull.headSha)
        notes.push("Checks unavailable: the head commit was not in the response.");
      const shown = files.items.slice(0, 30);
      return {
        output: {
          repository,
          truncated: detail.truncated,
          pull: {
            ...pullOutput(detail.pull),
            body: clip(detail.pull.body, 2000),
            additions: detail.pull.additions,
            deletions: detail.pull.deletions,
            changedFiles: detail.pull.changedFiles,
            mergeable: detail.pull.mergeable,
            headSha: detail.pull.headSha,
          },
          files: shown,
          checksState: checks?.state ?? null,
          checks: (checks?.checks ?? []).slice(0, 30),
          notes: notes.slice(0, 10).map((entry) => clip(entry, 300)),
        },
        card: pullCard(detail.pull, shown, checks, notes),
      };
    }
    case "forgejo.pr.diff": {
      const number = integer(args, "number");
      const { diff, truncated } = await api.diff(repository, number);
      return { output: { repository, number, diff: diff.slice(0, 32768), truncated } };
    }
    case "forgejo.issue.list": {
      const query = args["query"];
      const { items, truncated } = await api.issues(
        repository,
        word(args, "state", ["open", "closed", "all"], "open"),
        page(args, "issue"),
        typeof query === "string" ? query : undefined,
      );
      return {
        output: {
          repository,
          truncated,
          issues: items.slice(0, 20).map(issueOutput),
        },
      };
    }
    case "forgejo.issue.view": {
      const number = integer(args, "number");
      const found = await api.issue(repository, number);
      const comments = await api.comments(repository, number, page(args, "comment")).catch(() => ({
        items: [],
        truncated: false,
      }));
      const detail = found.issue;
      return {
        output: {
          repository,
          truncated: found.truncated || comments.truncated,
          issue: { ...issueOutput(detail), body: clip(detail.body, 2000) },
          comments: comments.items
            .slice(0, 10)
            .map((entry) => ({ ...entry, body: clip(entry.body, 1000) })),
        },
      };
    }
    case "forgejo.run.list": {
      const status = args["status"];
      const { items, truncated } = await api.runs(
        repository,
        typeof status === "string" ? status : undefined,
        page(args, "run"),
      );
      return { output: { repository, truncated, runs: items.slice(0, 20).map(runOutput) } };
    }
    case "forgejo.run.view": {
      const id = integer(args, "runId");
      const notes: string[] = [];
      const found = await api.run(repository, id);
      if (found.truncated) notes.push(note("The run"));
      const jobs = await api.jobs(repository, id).catch((error) => {
        notes.push(`Jobs unavailable: ${String(error)}`);
        return { items: [], truncated: false };
      });
      if (jobs.truncated) notes.push(note("The job list"));
      const shown = jobs.items.slice(0, 16).map((entry) => ({
        ...entry,
        steps: entry.steps.slice(0, 64),
      }));
      return {
        output: {
          repository,
          truncated: found.truncated || jobs.truncated,
          run: runOutput(found.run),
          jobs: shown,
        },
        card: runCard(found.run, shown, notes),
      };
    }
    case "forgejo.run.logs": {
      const jobId = integer(args, "jobId");
      const filter = args["filter"];
      const { text, truncated } = await api.logs(repository, jobId, {
        ...(optional(args, "step") === undefined ? {} : { step: integer(args, "step") }),
        ...(typeof filter === "string" && filter !== "" ? { filter } : {}),
        tail: args["tail"] !== false,
      });
      return { output: { repository, jobId, text: text.slice(0, 32768), truncated } };
    }
    default:
      throw new ForgejoError(`Unknown tool ${tool}`);
  }
}

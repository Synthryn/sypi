import type { Repository } from "./api.ts";
import {
  finish,
  incomplete,
  integer,
  known,
  pullNumber,
  type Args,
  type ToolContext,
  type ToolResult,
} from "./args.ts";
import { pullCard, runCard } from "./cards.ts";
import { overall } from "./models.ts";
import { checkSummary, fileRows, jobRows, reading, runLabel } from "./render.ts";
import { prStatus } from "./status.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";
export async function pullView(
  args: Args,
  ctx: ToolContext,
  repository: Repository,
): Promise<ToolResult> {
  const number = await pullNumber(args, ctx, repository);
  const notes: string[] = [];
  const detail = await ctx.api.pull(repository, number);
  const pull = detail.pull;
  if (detail.truncated) notes.push(incomplete("The pull request"));
  const files = await ctx.api.files(repository, number, { limit: 30, page: 1 }).catch((error) => {
    notes.push(`Changed files unavailable: ${String(error)}`);
    return { items: [], truncated: false };
  });
  if (files.truncated || files.items.length < (pull.changedFiles ?? 0))
    notes.push("Only the first changed files are listed; use github.pr.files or github.pr.diff.");
  const found = pull.headSha
    ? await ctx.api.checks(repository, pull.headSha).catch((error) => {
        notes.push(`Checks unavailable: ${String(error)}`);
        return null;
      })
    : null;
  if (!pull.headSha) notes.push("Checks unavailable: the head commit was not in the response.");
  const checks = found && { state: overall(found.checks), checks: found.checks };
  const reviews =
    ctx.panelComments > 0
      ? await ctx.api
          .reviewComments(repository, number, { limit: ctx.panelComments, page: 1 })
          .then((listed) => listed.items)
          .catch((error) => {
            notes.push(`Review comments unavailable: ${String(error)}`);
            return [];
          })
      : [];
  const shown = files.items.slice(0, 30);
  const output = finish(
    reading("pull", repository, {
      path: `#${number}`,
      summary: `#${number} ${clipLine(pull.title, 300)}`,
      meta: known({
        state: pull.state,
        author: pull.author,
        branches: `${pull.head} → ${pull.base}`,
        changes:
          pull.additions === null
            ? undefined
            : `+${pull.additions} −${pull.deletions} in ${pull.changedFiles} files`,
        mergeable: pull.mergeable === null ? undefined : pull.mergeable ? "yes" : "conflicts",
        "merge state": pull.mergeState,
        comments: pull.comments === null ? undefined : String(pull.comments),
        "review comments": pull.reviewComments === null ? undefined : String(pull.reviewComments),
        labels: pull.labels.join(", "),
        checks: checks && checkSummary(checks.state, checks.checks),
        head: pull.headSha,
        url: pull.url,
      }),
      ...fileRows(shown),
      text: clipLine(pull.body, 2000),
      truncated: detail.truncated,
      notes,
    }),
  );
  return {
    output: { ...output },
    card: pullCard(pull, shown, checks, reviews, notes),
    status: prStatus(pull, checks?.state ?? null),
  };
}

export async function runView(
  args: Args,
  ctx: ToolContext,
  repository: Repository,
): Promise<ToolResult> {
  const id = integer(args, "runId");
  const notes: string[] = [];
  const found = await ctx.api.run(repository, id);
  if (found.truncated) notes.push(incomplete("The run"));
  const jobs = await ctx.api.jobs(repository, id).catch((error) => {
    notes.push(`Jobs unavailable: ${String(error)}`);
    return { items: [], truncated: false };
  });
  if (jobs.truncated) notes.push(incomplete("The job list"));
  const run = found.run;
  const shown = jobs.items
    .slice(0, 16)
    .map((entry) => ({ ...entry, steps: entry.steps.slice(0, 64) }));
  const output = finish(
    reading("run", repository, {
      path: String(run.id),
      summary: `Run ${runLabel(run)} ${clipLine(run.title, 300)}`,
      meta: known({
        status: run.status,
        workflow: run.workflow,
        branch: run.branch,
        event: run.event,
        sha: run.sha,
        actor: run.actor,
        url: run.url,
      }),
      ...jobRows(shown),
      truncated: found.truncated || jobs.truncated,
      notes,
    }),
  );
  return { output: { ...output }, card: runCard(run, shown, notes) };
}

/** Lines of a job log: those containing `filter` (any case), and the end (or start) of what is left. */
export function logText(raw: string, filter: string | undefined, tail: boolean) {
  const lines = raw.split(/\r?\n/u);
  const wanted =
    filter === undefined
      ? lines
      : lines.filter((l) => l.toLowerCase().includes(filter.toLowerCase()));
  const joined = wanted.join("\n");
  const cut = joined.length > 32768;
  return { text: cut ? (tail ? joined.slice(-32768) : joined.slice(0, 32768)) : joined, cut };
}

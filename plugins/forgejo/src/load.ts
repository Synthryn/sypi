import type { Listed, Repository } from "./api.ts";
import type { ToolContext } from "./args.ts";
import type {
  Check,
  CheckState,
  ChangedFile,
  Comment,
  Issue,
  Job,
  PullDetail,
  Review,
  ReviewComment,
  Run,
} from "./models.ts";
import { incomplete, logText } from "./render.ts";

/** Reads that may fail without failing the whole view: the failure becomes a note. */
async function soft<T>(
  notes: string[],
  what: string,
  work: () => Promise<T>,
  empty: T,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    notes.push(`${what} unavailable: ${String(error)}`);
    return empty;
  }
}
const none = <T>(): Listed<T> => ({ items: [], truncated: false });

export interface PullData {
  readonly pull: PullDetail;
  readonly files: ChangedFile[];
  readonly checks: { state: CheckState | null; checks: Check[] } | null;
  readonly reviews: Review[];
  readonly comments: ReviewComment[];
  readonly diff: string;
  readonly notes: string[];
  readonly truncated: boolean;
}

/** Reviews, then the comments of those that have some, until `budget` comments are read. */
async function loadReviews(
  ctx: ToolContext,
  repository: Repository,
  number: number,
  budget: number,
  notes: string[],
) {
  if (budget === 0) return { reviews: [] as Review[], comments: [] as ReviewComment[] };
  const listed = await soft(
    notes,
    "Reviews",
    () => ctx.api.reviews(repository, number, { limit: 10, page: 1 }),
    none<Review>(),
  );
  const comments: ReviewComment[] = [];
  for (const entry of listed.items) {
    if (entry.comments === 0 || comments.length >= budget) continue;
    const got = await soft(
      notes,
      "Review comments",
      () => ctx.api.reviewComments(repository, number, entry.id),
      none<ReviewComment>(),
    );
    comments.push(...got.items);
  }
  return { reviews: listed.items, comments: comments.slice(0, budget) };
}

/** One pull request with what its card shows: files, checks, reviews and the start of the diff. */
export async function loadPull(
  ctx: ToolContext,
  repository: Repository,
  number: number,
): Promise<PullData> {
  const notes: string[] = [];
  const detail = await ctx.api.pull(repository, number);
  const pull = detail.pull;
  if (detail.truncated) notes.push(incomplete("The pull request"));
  const [files, checks, reviewed, diff] = await Promise.all([
    soft(
      notes,
      "Changed files",
      () => ctx.api.files(repository, number, { limit: 30, page: 1 }),
      none<ChangedFile>(),
    ),
    pull.headSha
      ? soft(notes, "Checks", () => ctx.api.checks(repository, pull.headSha), null)
      : Promise.resolve(null),
    loadReviews(ctx, repository, number, ctx.config.reviewComments, notes),
    ctx.config.diffFiles > 0
      ? soft(notes, "The diff", () => ctx.api.diff(repository, number), {
          diff: "",
          truncated: false,
        })
      : Promise.resolve({ diff: "", truncated: false }),
  ]);
  if (!pull.headSha) notes.push("Checks unavailable: the head commit was not in the response.");
  if (files.truncated || files.items.length < (pull.changedFiles ?? 0))
    notes.push("Only the first changed files are listed; use forgejo.pr.diff.");
  return {
    pull,
    files: files.items.slice(0, 30),
    checks: checks && { state: checks.state, checks: checks.checks },
    reviews: reviewed.reviews,
    comments: reviewed.comments,
    diff: diff.diff,
    notes,
    truncated: detail.truncated,
  };
}

export interface IssueData {
  readonly issue: Issue & { body: string };
  readonly comments: Comment[];
  readonly notes: string[];
  readonly truncated: boolean;
}
export async function loadIssue(
  ctx: ToolContext,
  repository: Repository,
  number: number,
  page = 1,
): Promise<IssueData> {
  const notes: string[] = [];
  const found = await ctx.api.issue(repository, number);
  const comments = await soft(
    notes,
    "Comments",
    () => ctx.api.comments(repository, number, { limit: 10, page }),
    none<Comment>(),
  );
  if (found.truncated) notes.push(incomplete("The issue"));
  return {
    issue: found.issue,
    comments: comments.items,
    notes,
    truncated: found.truncated || comments.truncated,
  };
}

export interface RunData {
  readonly run: Run;
  readonly jobs: Job[];
  /** The log shown: the job asked for, else the first failed job, else the last. */
  readonly log: { job: Job; text: string; cut: boolean } | undefined;
  readonly notes: string[];
  readonly truncated: boolean;
}
export async function loadRun(
  ctx: ToolContext,
  repository: Repository,
  id: number,
  jobId?: number,
): Promise<RunData> {
  const notes: string[] = [];
  const found = await ctx.api.run(repository, id);
  if (found.truncated) notes.push(incomplete("The run"));
  const listed = await soft(notes, "Jobs", () => ctx.api.jobs(repository, id), none<Job>());
  if (listed.truncated) notes.push(incomplete("The job list"));
  const jobs = listed.items
    .slice(0, 16)
    .map((entry) => ({ ...entry, steps: entry.steps.slice(0, 64) }));
  const chosen =
    jobs.find((entry) => entry.id === jobId) ??
    jobs.find((entry) => entry.status === "failure") ??
    jobs.at(-1);
  const raw = chosen
    ? await soft(
        notes,
        "The log",
        () => ctx.api.logs(repository, chosen.id, { tail: true }),
        undefined,
      )
    : undefined;
  const shown = raw && logText(raw.text, undefined, true, ctx.config.logLines);
  return {
    run: found.run,
    jobs,
    log:
      chosen && shown
        ? { job: chosen, text: shown.text, cut: shown.cut || raw.truncated }
        : undefined,
    notes,
    truncated: found.truncated || listed.truncated,
  };
}

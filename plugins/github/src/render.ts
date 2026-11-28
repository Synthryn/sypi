import type {
  Check,
  CheckState,
  ChangedFile,
  Comment,
  CodeHit,
  Issue,
  Job,
  Pull,
  Release,
  ReviewComment,
  Run,
} from "./models.ts";

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export const day = (stamp: string): string => stamp.slice(0, 10);

/**
 * The shape every read tool returns. Its `type`, `summary`, `meta`, `columns` and `rows` are what
 * the session's structured card draws as a headline, key/value grid and table; `text` is a diff or
 * prose. Fields a tool has nothing for stay empty so the shape never changes.
 */
export interface Reading {
  type: string;
  repository: string;
  path: string;
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  notes: string[];
}
export const reading = (
  type: string,
  repository: string,
  fields: Partial<Omit<Reading, "type" | "repository">> = {},
): Reading => ({
  type,
  repository,
  path: "",
  summary: "",
  meta: [],
  columns: [],
  rows: [],
  text: "",
  truncated: false,
  notes: [],
  ...fields,
});

/** Table rows are bounded so one tool result stays inside a host frame. */
export const MAX_ROWS = 50;
export const MAX_NOTES = 10;

export const pullRows = (pulls: readonly Pull[]) => ({
  columns: ["#", "title", "state", "author", "branch", "updated"],
  rows: pulls.map((p) => [
    String(p.number),
    clip(p.title, 120),
    p.state,
    p.author,
    `${p.head} → ${p.base}`,
    day(p.updatedAt),
  ]),
});
export const issueRows = (issues: readonly Issue[]) => ({
  columns: ["#", "title", "state", "author", "labels", "comments", "updated"],
  rows: issues.map((i) => [
    String(i.number),
    clip(i.title, 120),
    i.state,
    i.author,
    i.labels.join(", "),
    i.comments === null ? "" : String(i.comments),
    day(i.updatedAt),
  ]),
});
export const fileRows = (files: readonly ChangedFile[]) => ({
  columns: ["file", "status", "+", "−"],
  rows: files.map((f) => [clip(f.path, 200), f.status, String(f.additions), String(f.deletions)]),
});
export const checkRows = (checks: readonly Check[]) => ({
  columns: ["check", "state"],
  rows: checks.map((c) => [clip(c.name, 120), c.state]),
});
export const commentRows = (comments: readonly Comment[]) => ({
  columns: ["author", "when", "comment"],
  rows: comments.map((c) => [c.author, day(c.createdAt), clip(c.body, 300)]),
});
export const reviewRows = (comments: readonly ReviewComment[]) => ({
  columns: ["id", "author", "where", "comment", "when"],
  rows: comments.map((c) => [
    String(c.id),
    c.author,
    c.path === "" ? "" : `${c.path}${c.line === null ? "" : `:${c.line}`}`,
    clip(c.body, 300),
    day(c.createdAt),
  ]),
});
export const runLabel = (run: Run): string =>
  run.number === null ? String(run.id) : `#${run.number}`;
export const runRows = (runs: readonly Run[]) => ({
  columns: ["id", "run", "title", "status", "branch", "event", "sha", "actor"],
  rows: runs.map((r) => [
    String(r.id),
    runLabel(r),
    clip(r.title, 100),
    r.status,
    r.branch,
    r.event,
    r.sha,
    r.actor,
  ]),
});
const FAILING = ["failure", "timed_out", "cancelled", "startup_failure", "action_required"];
/** `7 ok` plus the names of the steps that failed. */
export const stepSummary = (job: Job): string => {
  const failed = job.steps.filter((s) => FAILING.includes(s.status));
  const ok = job.steps.filter((s) => s.status === "success").length;
  return [`${ok}/${job.steps.length} ok`, ...failed.map((s) => `✗ ${clip(s.name, 80)}`)].join("; ");
};
export const jobRows = (jobs: readonly Job[]) => ({
  columns: ["job id", "job", "status", "steps"],
  rows: jobs.map((j) => [String(j.id), clip(j.name, 100), j.status, stepSummary(j)]),
});
export const releaseRows = (releases: readonly Release[]) => ({
  columns: ["tag", "name", "published", "kind", "author"],
  rows: releases.map((r) => [
    r.tag,
    clip(r.name, 100),
    day(r.publishedAt),
    r.draft ? "draft" : r.prerelease ? "pre-release" : "release",
    r.author,
  ]),
});
export const assetRows = (release: Release) => ({
  columns: ["asset", "bytes", "downloads"],
  rows: release.assets.map((a) => [clip(a.name, 120), String(a.size), String(a.downloads)]),
});
export const hitRows = (hits: readonly CodeHit[]) => ({
  columns: ["repository", "path", "match"],
  rows: hits.map((h) => [h.repository, h.path, clip(h.fragment, 200)]),
});

export function checkSummary(state: CheckState | null, checks: readonly Check[]): string {
  if (state === null) return "no checks";
  const count = (wanted: CheckState) => checks.filter((c) => c.state === wanted).length;
  return `${state}: ${count("success")} passing, ${count("failure")} failing, ${count("pending")} pending${count("warning") > 0 ? `, ${count("warning")} other` : ""}`;
}

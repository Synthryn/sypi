import { clip } from "./nodes.ts";
import type {
  Check,
  CheckState,
  ChangedFile,
  Comment,
  Issue,
  Job,
  Pull,
  Review,
  ReviewComment,
  Run,
} from "./models.ts";

export { clip };
export const day = (stamp: string): string => stamp.slice(0, 10);

/**
 * The shape every read tool returns. Its `type`, `summary`, `meta`, `columns` and `rows` are what
 * the session's structured card draws as a headline, key/value grid and table; `text` is a diff,
 * a log or prose. Fields a tool has nothing for stay empty so the shape never changes.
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

/** Table rows and notes are bounded so one tool result stays inside a host frame. */
export const MAX_ROWS = 50;
export const MAX_NOTES = 10;
export const TEXT_BYTES = 32768;

export const known = (
  meta: Record<string, string | null | undefined | false>,
): { key: string; value: string }[] =>
  Object.entries(meta).flatMap(([key, value]) => (value ? [{ key, value: clip(value, 400) }] : []));
export const finish = (value: Reading): Reading => ({
  ...value,
  rows: value.rows.slice(0, MAX_ROWS),
  notes: value.notes.slice(0, MAX_NOTES).map((entry) => clip(entry, 300)),
});
export const incomplete = (what: string) =>
  `${what} was incomplete: the response was cut at its size cap, so some fields are missing.`;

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
export const reviewRows = (reviews: readonly Review[], comments: readonly ReviewComment[]) => ({
  columns: ["author", "verdict", "where", "comment", "when"],
  rows: [
    ...reviews.map((r) => [
      r.author,
      r.state.toLowerCase(),
      "",
      clip(r.body, 300),
      day(r.submittedAt),
    ]),
    ...comments.map((c) => [
      c.author,
      "comment",
      c.path === "" ? "" : `${c.path}${c.line === null ? "" : `:${c.line}`}`,
      clip(c.body, 300),
      day(c.createdAt),
    ]),
  ],
});
export const runLabel = (run: Run): string =>
  run.number === null ? String(run.id) : `#${run.number}`;
export const runRows = (runs: readonly Run[]) => ({
  columns: ["id", "run", "title", "status", "branch", "event", "sha", "actor"],
  rows: runs.map((r) => [
    String(r.id),
    runLabel(r),
    clip(r.title || r.workflow, 100),
    r.status,
    r.branch,
    r.event,
    r.sha,
    r.actor,
  ]),
});
const FAILING = ["failure", "cancelled", "error"];
/** `7/8 ok` plus the names of the steps that failed. */
export const stepSummary = (job: Job): string => {
  const failed = job.steps.filter((s) => FAILING.includes(s.status));
  const ok = job.steps.filter((s) => s.status === "success").length;
  return [`${ok}/${job.steps.length} ok`, ...failed.map((s) => `✗ ${clip(s.name, 80)}`)].join("; ");
};
export const jobRows = (jobs: readonly Job[]) => ({
  columns: ["job id", "job", "status", "steps"],
  rows: jobs.map((j) => [String(j.id), clip(j.name, 100), j.status, stepSummary(j)]),
});

export function checkSummary(state: CheckState | null, checks: readonly Check[]): string {
  if (state === null) return "no checks";
  const count = (wanted: CheckState) => checks.filter((c) => c.state === wanted).length;
  return `${state}: ${count("success")} passing, ${count("failure")} failing, ${count("pending")} pending${count("warning") > 0 ? `, ${count("warning")} other` : ""}`;
}

/** The last `lines` lines of a text; with a filter, only the lines containing it first. */
export function logText(raw: string, filter: string | undefined, tail: boolean, lines: number) {
  const all = raw.split(/\r?\n/u);
  const wanted =
    filter === undefined ? all : all.filter((l) => l.toLowerCase().includes(filter.toLowerCase()));
  const kept = tail ? wanted.slice(-lines) : wanted.slice(0, lines);
  const joined = kept.join("\n");
  const cut = joined.length > TEXT_BYTES;
  return {
    text: cut ? (tail ? joined.slice(-TEXT_BYTES) : joined.slice(0, TEXT_BYTES)) : joined,
    cut: cut || kept.length < wanted.length,
  };
}

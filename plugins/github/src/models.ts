/**
 * Compact shapes built from the GitHub REST objects. A response can arrive cut off (the host caps
 * GET bodies, and `gh` output is capped too), so every field is optional on the wire and falls back
 * to "" / null here.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
const int = (value: unknown): number | null =>
  Number.isSafeInteger(value) ? (value as number) : null;
const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
export const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const person = (value: unknown): string => text(record(value)["login"]);
const names = (value: unknown): string[] =>
  items(value)
    .map((entry) => text(record(entry)["name"]))
    .filter((name) => name !== "");

type PullState = "open" | "closed" | "merged" | "draft";
export interface Pull {
  number: number;
  title: string;
  state: PullState;
  author: string;
  head: string;
  base: string;
  url: string;
  labels: string[];
  updatedAt: string;
}
export interface PullDetail extends Pull {
  body: string;
  comments: number | null;
  reviewComments: number | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  mergeable: boolean | null;
  mergeState: string;
  headSha: string;
}
export interface ChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}
export type CheckState = "success" | "pending" | "failure" | "warning";
export interface Check {
  name: string;
  state: CheckState;
  url: string;
}
export interface Issue {
  number: number;
  title: string;
  state: "open" | "closed";
  author: string;
  url: string;
  comments: number | null;
  labels: string[];
  updatedAt: string;
}
export interface Comment {
  author: string;
  body: string;
  createdAt: string;
}
export interface ReviewComment extends Comment {
  id: number;
  path: string;
  line: number | null;
  replyTo: number | null;
}
export interface Run {
  id: number;
  number: number | null;
  title: string;
  status: string;
  branch: string;
  event: string;
  sha: string;
  workflow: string;
  actor: string;
  url: string;
}
export interface Job {
  id: number;
  name: string;
  status: string;
  steps: { name: string; status: string }[];
}
export interface Repo {
  fullName: string;
  description: string;
  private: boolean | null;
  defaultBranch: string;
  stars: number | null;
  forks: number | null;
  openIssues: number | null;
  archived: boolean | null;
  url: string;
}
export interface Release {
  tag: string;
  name: string;
  draft: boolean;
  prerelease: boolean;
  publishedAt: string;
  author: string;
  url: string;
  body: string;
  assets: { name: string; size: number; downloads: number }[];
}
export interface CodeHit {
  repository: string;
  path: string;
  url: string;
  fragment: string;
}

export function pull(value: unknown): Pull {
  const raw = record(value);
  const state = text(raw["state"]) === "closed" ? "closed" : "open";
  return {
    number: int(raw["number"]) ?? 0,
    title: text(raw["title"]),
    state:
      raw["merged"] === true ||
      text(raw["merged_at"]) !== "" ||
      text(record(raw["pull_request"])["merged_at"]) !== ""
        ? "merged"
        : state === "open" && raw["draft"] === true
          ? "draft"
          : state,
    author: person(raw["user"]),
    head: text(record(raw["head"])["ref"]),
    base: text(record(raw["base"])["ref"]),
    url: text(raw["html_url"]),
    labels: names(raw["labels"]),
    updatedAt: text(raw["updated_at"]),
  };
}
export function pullDetail(value: unknown): PullDetail {
  const raw = record(value);
  return {
    ...pull(value),
    body: text(raw["body"]),
    comments: int(raw["comments"]),
    reviewComments: int(raw["review_comments"]),
    additions: int(raw["additions"]),
    deletions: int(raw["deletions"]),
    changedFiles: int(raw["changed_files"]),
    mergeable: flag(raw["mergeable"]),
    mergeState: text(raw["mergeable_state"]),
    headSha: text(record(raw["head"])["sha"]),
  };
}
export function changedFile(value: unknown): ChangedFile {
  const raw = record(value);
  return {
    path: text(raw["filename"]),
    status: text(raw["status"]),
    additions: int(raw["additions"]) ?? 0,
    deletions: int(raw["deletions"]) ?? 0,
  };
}
const FAILED = ["failure", "timed_out", "startup_failure", "action_required", "stale"];
/** A check run (`status`/`conclusion`) as one state. */
export function checkRun(value: unknown): Check {
  const raw = record(value);
  const conclusion = text(raw["conclusion"]);
  const done = text(raw["status"]) === "completed";
  return {
    name: text(raw["name"]),
    url: text(raw["html_url"]),
    state: !done
      ? "pending"
      : ["success", "neutral", "skipped"].includes(conclusion)
        ? "success"
        : FAILED.includes(conclusion)
          ? "failure"
          : "warning",
  };
}
/** A legacy commit status. */
export function commitStatus(value: unknown): Check {
  const raw = record(value);
  const state = text(raw["state"]);
  return {
    name: text(raw["context"]),
    url: text(raw["target_url"]),
    state:
      state === "success"
        ? "success"
        : state === "failure" || state === "error"
          ? "failure"
          : "pending",
  };
}
export function overall(checks: readonly Check[]): CheckState | null {
  if (checks.length === 0) return null;
  for (const state of ["failure", "pending", "warning"] as const)
    if (checks.some((entry) => entry.state === state)) return state;
  return "success";
}
export function issue(value: unknown): Issue {
  const raw = record(value);
  return {
    number: int(raw["number"]) ?? 0,
    title: text(raw["title"]),
    state: text(raw["state"]) === "closed" ? "closed" : "open",
    author: person(raw["user"]),
    url: text(raw["html_url"]),
    comments: int(raw["comments"]),
    labels: names(raw["labels"]),
    updatedAt: text(raw["updated_at"]),
  };
}
export const isPullRequest = (value: unknown): boolean =>
  record(value)["pull_request"] !== undefined;
export function comment(value: unknown): Comment {
  const raw = record(value);
  return {
    author: person(raw["user"]),
    body: text(raw["body"]),
    createdAt: text(raw["created_at"]),
  };
}
export function reviewComment(value: unknown): ReviewComment {
  const raw = record(value);
  return {
    ...comment(value),
    id: int(raw["id"]) ?? 0,
    path: text(raw["path"]),
    line: int(raw["line"]) ?? int(raw["original_line"]),
    replyTo: int(raw["in_reply_to_id"]),
  };
}
const runStatus = (raw: Json) => text(raw["conclusion"]) || text(raw["status"]) || "unknown";
export function run(value: unknown): Run {
  const raw = record(value);
  return {
    id: int(raw["id"]) ?? 0,
    number: int(raw["run_number"]),
    title: text(raw["display_title"]) || text(raw["name"]),
    status: runStatus(raw),
    branch: text(raw["head_branch"]),
    event: text(raw["event"]),
    sha: text(raw["head_sha"]).slice(0, 8),
    workflow: text(raw["name"]),
    actor: person(raw["actor"]),
    url: text(raw["html_url"]),
  };
}
export function job(value: unknown): Job {
  const raw = record(value);
  return {
    id: int(raw["id"]) ?? 0,
    name: text(raw["name"]),
    status: runStatus(raw),
    steps: items(raw["steps"]).map((step) => ({
      name: text(record(step)["name"]),
      status: runStatus(record(step)),
    })),
  };
}
export function repo(value: unknown): Repo {
  const raw = record(value);
  return {
    fullName: text(raw["full_name"]),
    description: text(raw["description"]),
    private: flag(raw["private"]),
    defaultBranch: text(raw["default_branch"]),
    stars: int(raw["stargazers_count"]),
    forks: int(raw["forks_count"]),
    openIssues: int(raw["open_issues_count"]),
    archived: flag(raw["archived"]),
    url: text(raw["html_url"]),
  };
}
export function release(value: unknown): Release {
  const raw = record(value);
  return {
    tag: text(raw["tag_name"]),
    name: text(raw["name"]),
    draft: raw["draft"] === true,
    prerelease: raw["prerelease"] === true,
    publishedAt: text(raw["published_at"]) || text(raw["created_at"]),
    author: person(raw["author"]),
    url: text(raw["html_url"]),
    body: text(raw["body"]),
    assets: items(raw["assets"]).map((entry) => ({
      name: text(record(entry)["name"]),
      size: int(record(entry)["size"]) ?? 0,
      downloads: int(record(entry)["download_count"]) ?? 0,
    })),
  };
}
export function codeHit(value: unknown): CodeHit {
  const raw = record(value);
  const first = record(items(raw["text_matches"])[0]);
  return {
    repository: text(record(raw["repository"])["full_name"]),
    path: text(raw["path"]),
    url: text(raw["html_url"]),
    fragment: text(first["fragment"]),
  };
}

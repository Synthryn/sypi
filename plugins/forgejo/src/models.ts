/**
 * Compact shapes built from Forgejo's API objects. The host caps GET responses, so a response can
 * arrive cut off: every field is therefore optional on the wire and falls back to "" / null here.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const int = (value: unknown): number | null =>
  Number.isSafeInteger(value) ? (value as number) : null;
const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const person = (value: unknown): string => text(record(value)["login"]);
const names = (value: unknown): string[] =>
  items(value)
    .map((entry) => text(record(entry)["name"]))
    .filter((name) => name !== "");

export type PullState = "open" | "closed" | "merged" | "draft";
export interface Pull {
  number: number;
  title: string;
  state: PullState;
  author: string;
  head: string;
  base: string;
  url: string;
  comments: number | null;
  labels: string[];
  updatedAt: string;
}
export interface PullDetail extends Pull {
  body: string;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  mergeable: boolean | null;
  headSha: string;
}
export type ChangedFile = {
  path: string;
  status: string;
  additions: number;
  deletions: number;
};
export type CheckState = "success" | "pending" | "failure" | "warning";
export type Check = {
  name: string;
  state: CheckState;
};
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
export type Comment = {
  author: string;
  body: string;
  createdAt: string;
};
export type Review = {
  id: number;
  author: string;
  state: string;
  body: string;
  comments: number;
  submittedAt: string;
};
export type ReviewComment = {
  id: number;
  author: string;
  path: string;
  line: number | null;
  body: string;
  createdAt: string;
};
export type Label = { id: number; name: string };
export type Run = {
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
};
export type Job = {
  id: number;
  name: string;
  status: string;
  steps: { name: string; status: string }[];
};
export type Repo = {
  fullName: string;
  description: string;
  private: boolean | null;
  defaultBranch: string;
  stars: number | null;
  forks: number | null;
  openIssues: number | null;
  openPulls: number | null;
  archived: boolean | null;
  url: string;
};

export function pull(value: unknown): Pull {
  const raw = record(value);
  const merged = raw["merged"] === true;
  const state = text(raw["state"]) === "closed" ? "closed" : "open";
  return {
    number: int(raw["number"]) ?? 0,
    title: text(raw["title"]),
    state: merged ? "merged" : state === "open" && raw["draft"] === true ? "draft" : state,
    author: person(raw["user"]),
    head: text(record(raw["head"])["ref"]),
    base: text(record(raw["base"])["ref"]),
    url: text(raw["html_url"]),
    comments: int(raw["comments"]),
    labels: names(raw["labels"]),
    updatedAt: text(raw["updated_at"]),
  };
}
export function pullDetail(value: unknown): PullDetail {
  const raw = record(value);
  return {
    ...pull(value),
    body: text(raw["body"]),
    additions: int(raw["additions"]),
    deletions: int(raw["deletions"]),
    changedFiles: int(raw["changed_files"]),
    mergeable: flag(raw["mergeable"]),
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
export function check(value: unknown): Check {
  const raw = record(value);
  const status = text(raw["status"]);
  return {
    name: text(raw["context"]),
    state:
      status === "success"
        ? "success"
        : status === "failure" || status === "error"
          ? "failure"
          : status === "warning"
            ? "warning"
            : "pending",
  };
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
export function review(value: unknown): Review {
  const raw = record(value);
  return {
    id: int(raw["id"]) ?? 0,
    author: person(raw["user"]),
    state: text(raw["state"]),
    body: text(raw["body"]),
    comments: int(raw["comments_count"]) ?? 0,
    submittedAt: text(raw["submitted_at"]),
  };
}
export function reviewComment(value: unknown): ReviewComment {
  const raw = record(value);
  return {
    id: int(raw["id"]) ?? 0,
    author: person(raw["user"]),
    path: text(raw["path"]),
    line: int(raw["position"]) ?? int(raw["line"]),
    body: text(raw["body"]),
    createdAt: text(raw["created_at"]),
  };
}
export function label(value: unknown): Label {
  const raw = record(value);
  return { id: int(raw["id"]) ?? 0, name: text(raw["name"]) };
}
export function comment(value: unknown): Comment {
  const raw = record(value);
  return {
    author: person(raw["user"]),
    body: text(raw["body"]),
    createdAt: text(raw["created_at"]),
  };
}
export function run(value: unknown): Run {
  const raw = record(value);
  return {
    id: int(raw["id"]) ?? 0,
    number: int(raw["index_in_repo"]),
    title: text(raw["title"]),
    status: text(raw["status"]) || "unknown",
    branch: text(raw["prettyref"]),
    event: text(raw["event"]) || text(raw["trigger_event"]),
    sha: text(raw["commit_sha"]).slice(0, 8),
    workflow: text(raw["workflow_id"]),
    actor: person(raw["trigger_user"]),
    url: text(raw["html_url"]),
  };
}
export function job(value: unknown): Job {
  const raw = record(value);
  return {
    id: int(raw["id"]) ?? 0,
    name: text(raw["name"]),
    status: text(raw["status"]) || "unknown",
    steps: items(raw["steps"]).map((step) => ({
      name: text(record(step)["name"]),
      status: text(record(step)["status"]) || "unknown",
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
    stars: int(raw["stars_count"]),
    forks: int(raw["forks_count"]),
    openIssues: int(raw["open_issues_count"]),
    openPulls: int(raw["open_pr_counter"]),
    archived: flag(raw["archived"]),
    url: text(raw["html_url"]),
  };
}
export { items };

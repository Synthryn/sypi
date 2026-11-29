/**
 * Compact shapes built from Bitbucket Cloud's REST answers. Every call asks for a few `fields=` only, and the
 * host may cut a response at its size cap, so every field is optional on the wire and falls back to "" (or 0).
 */
export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const count = (value: unknown): number => {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
};
export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
/** Text cut to `max` characters with its line breaks kept. */
export const cut = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
/** "2026-11-20" from an ISO timestamp. */
export const day = (value: unknown): string => text(value).slice(0, 10);
/** A person's short name: the nickname, else the display name. */
const who = (value: unknown): string => {
  const raw = record(value);
  return text(raw["nickname"]) || text(raw["display_name"]);
};

/** One word for a build, pipeline or step state, whichever of Bitbucket's vocabularies it came from. */
export type Status = "success" | "failed" | "running" | "pending" | "stopped" | "";
const STATUS: Readonly<Record<string, Status>> = {
  SUCCESSFUL: "success",
  FAILED: "failed",
  ERROR: "failed",
  INPROGRESS: "running",
  IN_PROGRESS: "running",
  PENDING: "pending",
  STOPPED: "stopped",
  EXPIRED: "stopped",
  NOT_RUN: "stopped",
  SKIPPED: "stopped",
};
/** `state` is `{name, result?: {name}}` for pipelines and steps, a plain word for commit statuses. */
export function status(state: unknown): Status {
  if (typeof state === "string") return STATUS[state] ?? "";
  const raw = record(state);
  const name = text(raw["name"]);
  return name === "COMPLETED"
    ? (STATUS[text(record(raw["result"])["name"])] ?? "")
    : (STATUS[name] ?? "");
}

export interface Repo {
  slug: string;
  /** `workspace/slug`. */
  name: string;
  private: boolean;
  language: string;
  branch: string;
  updated: string;
  url: string;
}
export interface Reviewer {
  name: string;
  approved: boolean;
  /** The reviewer asked for changes. */
  changes: boolean;
}
export interface Pull {
  id: number;
  title: string;
  /** open, merged or declined. */
  state: string;
  draft: boolean;
  author: string;
  updated: string;
  url: string;
  source: string;
  destination: string;
  description: string;
  comments: number;
  tasks: number;
  reviewers: Reviewer[];
  approvals: number;
  closeSource: boolean;
  /** The combined build state; "" when it is not known. */
  build: Status;
}
export interface Build {
  name: string;
  status: Status;
}
export interface Comment {
  author: string;
  when: string;
  body: string;
}
export interface FileChange {
  path: string;
  /** added, modified, removed, renamed. */
  kind: string;
  added: number;
  removed: number;
}
export interface Pipeline {
  uuid: string;
  /** The number the repository shows. */
  id: number;
  status: Status;
  ref: string;
  refType: string;
  /** The whole commit hash; a rerun is pinned to it. */
  commit: string;
  created: string;
  duration: number;
  by: string;
}
export interface Step {
  name: string;
  status: Status;
  duration: number;
}

export function repo(value: unknown): Repo | undefined {
  const raw = record(value);
  const name = text(raw["full_name"]);
  if (name === "") return undefined;
  return {
    slug: text(raw["slug"]),
    name,
    private: raw["is_private"] === true,
    language: text(raw["language"]),
    branch: text(record(raw["mainbranch"])["name"]),
    updated: day(raw["updated_on"]),
    url: text(record(record(raw["links"])["html"])["href"]),
  };
}

const reviewer = (value: unknown): Reviewer | undefined => {
  const raw = record(value);
  if (raw["role"] !== "REVIEWER") return undefined;
  return {
    name: who(raw["user"]),
    approved: raw["approved"] === true,
    changes: raw["state"] === "changes_requested",
  };
};
export function pull(value: unknown): Pull | undefined {
  const raw = record(value);
  const id = count(raw["id"]);
  if (id === 0) return undefined;
  const reviewers = list(raw["participants"]).flatMap((entry) => reviewer(entry) ?? []);
  return {
    id,
    title: text(raw["title"]),
    state: text(raw["state"]).toLowerCase(),
    draft: raw["draft"] === true,
    author: who(raw["author"]),
    updated: day(raw["updated_on"]),
    url: text(record(record(raw["links"])["html"])["href"]),
    source: text(record(record(raw["source"])["branch"])["name"]),
    destination: text(record(record(raw["destination"])["branch"])["name"]),
    description: text(raw["description"]),
    comments: count(raw["comment_count"]),
    tasks: count(raw["task_count"]),
    reviewers,
    approvals: reviewers.filter((entry) => entry.approved).length,
    closeSource: raw["close_source_branch"] === true,
    build: "",
  };
}
export function build(value: unknown): Build | undefined {
  const raw = record(value);
  const name = text(raw["name"]) || text(raw["key"]);
  return name === "" ? undefined : { name, status: status(raw["state"]) };
}
/** The one state a list row shows for all of a pull request's builds. */
export function combined(builds: readonly Build[]): Status {
  for (const wanted of ["failed", "running", "pending"] as const)
    if (builds.some((entry) => entry.status === wanted)) return wanted;
  return builds.length > 0 && builds.every((entry) => entry.status === "success") ? "success" : "";
}
/** A person's comment; a deleted one is not shown. */
export function comment(value: unknown): Comment | undefined {
  const raw = record(value);
  const body = text(record(raw["content"])["raw"]);
  if (raw["deleted"] === true || body === "") return undefined;
  return { author: who(raw["user"]), when: day(raw["created_on"]), body };
}
export function file(value: unknown): FileChange | undefined {
  const raw = record(value);
  const path = text(record(raw["new"])["path"]) || text(record(raw["old"])["path"]);
  return path === ""
    ? undefined
    : {
        path,
        kind: text(raw["status"]),
        added: count(raw["lines_added"]),
        removed: count(raw["lines_removed"]),
      };
}
export function pipeline(value: unknown): Pipeline | undefined {
  const raw = record(value);
  const id = count(raw["build_number"]);
  const uuid = text(raw["uuid"]);
  if (id === 0 || uuid === "") return undefined;
  const target = record(raw["target"]);
  return {
    uuid,
    id,
    status: status(raw["state"]),
    ref: text(target["ref_name"]),
    refType: text(target["ref_type"]),
    commit: text(record(target["commit"])["hash"]),
    created: day(raw["created_on"]),
    duration: count(raw["duration_in_seconds"]),
    by: who(raw["creator"]),
  };
}
export function step(value: unknown): Step | undefined {
  const raw = record(value);
  const name = text(raw["name"]);
  return name === ""
    ? undefined
    : {
        name,
        status: status(raw["state"]),
        duration: count(raw["duration_in_seconds"]),
      };
}

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const TONES: Readonly<Record<string, Tone>> = {
  success: "success",
  merged: "success",
  failed: "danger",
  declined: "danger",
  running: "info",
  open: "info",
  pending: "warning",
};
/** A state word as a tone for a badge. */
export const tone = (word: string): Tone => TONES[word] ?? "neutral";

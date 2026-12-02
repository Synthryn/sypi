/**
 * Compact shapes built from GitLab's REST answers. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" (or 0) here.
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
/** Text cut to `max` characters with its line breaks kept. */
export const cut = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
/** "2026-11-20" from an ISO timestamp. */
export const day = (value: unknown): string => text(value).slice(0, 10);

export interface Pipeline {
  id: number;
  status: string;
  ref: string;
  sha: string;
  url: string;
  created: string;
}
export interface Job {
  id: number;
  name: string;
  stage: string;
  status: string;
  /** A failure that does not fail the pipeline. */
  optional: boolean;
  url: string;
}
export interface Item {
  /** The number the project shows (`!12`, `#7`). */
  iid: number;
  kind: "merge_request" | "issue";
  title: string;
  state: string;
  draft: boolean;
  author: string;
  updated: string;
  url: string;
  labels: string[];
  description: string;
  source: string;
  target: string;
  /** Files changed, as GitLab counts them (`1000+` is capped). */
  files: string;
  conflicts: boolean;
  pipeline: Pipeline | undefined;
  comments: number;
}
export interface Note {
  author: string;
  when: string;
  body: string;
}
export interface Diff {
  path: string;
  added: number;
  removed: number;
}
/** One file of a merge request with the text GitLab gives for it (hunks only, no file header). */
export interface FileDiff extends Diff {
  oldPath: string;
  text: string;
  created: boolean;
  deleted: boolean;
}

export function pipeline(value: unknown): Pipeline | undefined {
  const raw = record(value);
  const id = count(raw["id"]);
  return id === 0
    ? undefined
    : {
        id,
        status: text(raw["status"]),
        ref: text(raw["ref"]),
        sha: text(raw["sha"]).slice(0, 8),
        url: text(raw["web_url"]),
        created: day(raw["created_at"]),
      };
}
export function job(value: unknown): Job | undefined {
  const raw = record(value);
  const id = count(raw["id"]);
  return id === 0
    ? undefined
    : {
        id,
        name: text(raw["name"]),
        stage: text(raw["stage"]),
        status: text(raw["status"]),
        optional: raw["allow_failure"] === true,
        url: text(raw["web_url"]),
      };
}
export function item(kind: Item["kind"], value: unknown): Item | undefined {
  const raw = record(value);
  const iid = count(raw["iid"]);
  if (iid === 0) return undefined;
  return {
    iid,
    kind,
    title: text(raw["title"]),
    state: text(raw["state"]),
    draft: raw["draft"] === true || raw["work_in_progress"] === true,
    author: text(record(raw["author"])["username"]),
    updated: day(raw["updated_at"]),
    url: text(raw["web_url"]),
    labels: list(raw["labels"]).filter((label): label is string => typeof label === "string"),
    description: text(raw["description"]),
    source: text(raw["source_branch"]),
    target: text(raw["target_branch"]),
    files: text(raw["changes_count"]),
    conflicts: raw["has_conflicts"] === true,
    pipeline: pipeline(raw["head_pipeline"] ?? raw["pipeline"]),
    comments: count(raw["user_notes_count"]),
  };
}
/** A person's comment; GitLab's own system notes ("added 1 commit") are not comments. */
export function note(value: unknown): Note | undefined {
  const raw = record(value);
  const body = text(raw["body"]);
  if (raw["system"] === true || body === "") return undefined;
  return { author: text(record(raw["author"])["username"]), when: day(raw["created_at"]), body };
}
/** Lines added and removed in one file's unified diff. */
export function diff(value: unknown): Diff | undefined {
  const raw = record(value);
  const path = text(raw["new_path"]) || text(raw["old_path"]);
  if (path === "") return undefined;
  let added = 0;
  let removed = 0;
  for (const line of text(raw["diff"]).split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { path, added, removed };
}

export function fileDiff(value: unknown): FileDiff | undefined {
  const counted = diff(value);
  if (!counted) return undefined;
  const raw = record(value);
  return {
    ...counted,
    oldPath: text(raw["old_path"]) || counted.path,
    text: text(raw["diff"]),
    created: raw["new_file"] === true,
    deleted: raw["deleted_file"] === true,
  };
}

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const TONES: Readonly<Record<string, Tone>> = {
  success: "success",
  passed: "success",
  merged: "success",
  failed: "danger",
  manual: "warning",
  running: "info",
  pending: "warning",
  created: "warning",
  opened: "info",
};
/** A state word as a tone for a badge. */
export const tone = (status: string): Tone => TONES[status] ?? "neutral";

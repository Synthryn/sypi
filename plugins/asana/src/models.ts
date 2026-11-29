/**
 * Compact shapes built from Asana's REST 1.0 answers (`{data: ...}`). The host may cut a response at its size cap,
 * so every field is optional on the wire and falls back to "" here.
 */
export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
/** Text cut to `max` characters with its line breaks kept. */
export const cut = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
const nameOf = (value: unknown): string => text(record(value)["name"]);

/** "2026-11-20 10:30" in UTC for an ISO timestamp; "" for anything else. */
export const stamp = (iso: string): string =>
  Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toISOString().slice(0, 16).replace("T", " ");
/** "11-21 09:00": a timestamp without the year. */
export const short = (iso: string) => stamp(iso).slice(5);

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export interface Due {
  readonly label: string;
  readonly tone: Tone;
}
/**
 * How a due date reads against `now`: overdue (danger) counts days, today is a warning, later dates are plain.
 * A finished task is never overdue. "" when there is no (valid) due date.
 */
export function due(dueOn: string, done: boolean, now: number): Due | undefined {
  const day = Date.parse(`${dueOn}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dueOn) || Number.isNaN(day)) return undefined;
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  const days = Math.round((day - today) / DAY_MS);
  if (done) return { label: shortDay(dueOn), tone: "neutral" };
  if (days < 0) return { label: `Overdue ${-days}d`, tone: "danger" };
  if (days === 0) return { label: "Today", tone: "warning" };
  if (days === 1) return { label: "Tomorrow", tone: "neutral" };
  return { label: shortDay(dueOn), tone: "neutral" };
}
/** "Dec 4" for "2025-12-04". */
const shortDay = (dueOn: string) =>
  `${MONTHS[Number(dueOn.slice(5, 7)) - 1] ?? ""} ${Number(dueOn.slice(8, 10))}`;

export interface Task {
  /** Asana's gid, what every request names. */
  gid: string;
  name: string;
  done: boolean;
  /** "YYYY-MM-DD" or "". */
  dueOn: string;
  assignee: string;
  projects: string[];
  /** The parent task's name for a subtask, or "". */
  parent: string;
  notes: string;
  subtasks: number;
  created: string;
  url: string;
}
export interface Project {
  gid: string;
  name: string;
  /** "" while the project has no owner. */
  owner: string;
  /** Asana's colour name (`light-green`), or "". */
  color: string;
  archived: boolean;
}
export interface Story {
  author: string;
  when: string;
  body: string;
}
export interface Workspace {
  gid: string;
  name: string;
}

export function task(value: unknown): Task | undefined {
  const raw = record(value);
  const gid = text(raw["gid"]);
  if (gid === "") return undefined;
  const count = raw["num_subtasks"];
  return {
    gid,
    name: text(raw["name"]),
    done: raw["completed"] === true,
    dueOn: text(raw["due_on"]),
    assignee: nameOf(raw["assignee"]),
    projects: list(raw["projects"]).map(nameOf).filter(Boolean),
    parent: nameOf(raw["parent"]),
    notes: text(raw["notes"]),
    subtasks: typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0,
    created: text(raw["created_at"]),
    url: text(raw["permalink_url"]),
  };
}
export function project(value: unknown): Project | undefined {
  const raw = record(value);
  const gid = text(raw["gid"]);
  return gid === ""
    ? undefined
    : {
        gid,
        name: text(raw["name"]),
        owner: nameOf(raw["owner"]),
        color: text(raw["color"]),
        archived: raw["archived"] === true,
      };
}
/** A person's comment; Asana's system stories ("changed the due date") are not comments. */
export function comment(value: unknown): Story | undefined {
  const raw = record(value);
  const body = text(raw["text"]);
  return raw["resource_subtype"] === "comment_added" && body !== ""
    ? { author: nameOf(raw["created_by"]), when: text(raw["created_at"]), body }
    : undefined;
}
export const workspace = (value: unknown): Workspace | undefined => {
  const raw = record(value);
  const gid = text(raw["gid"]);
  return gid === "" ? undefined : { gid, name: text(raw["name"]) };
};

/**
 * Compact shapes built from Todoist's REST v2 answers. The host may cut a response at its size cap, so every field
 * is optional on the wire and falls back to "" here. Todoist's priority is 4 = urgent (p1 in its apps) .. 1 = normal (p4).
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
/** "Dec 4" for "2025-12-04". */
const shortDay = (date: string) =>
  `${MONTHS[Number(date.slice(5, 7)) - 1] ?? ""} ${Number(date.slice(8, 10))}`;
/**
 * How a due date reads against `now`: overdue (danger) counts days, today is a warning, later dates are plain.
 * A finished task is never overdue. undefined when there is no (valid) due date.
 */
export function due(found: Pick<Task, "dueDate" | "dueTime" | "recurring" | "done">, now: number) {
  const day = Date.parse(`${found.dueDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(found.dueDate) || Number.isNaN(day)) return undefined;
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  const days = Math.round((day - today) / DAY_MS);
  const at = found.dueTime ? ` ${found.dueTime}` : "";
  const again = found.recurring ? " repeats" : "";
  const make = (words: string, tone: Tone): Due => ({ label: `${words}${at}${again}`, tone });
  if (found.done) return make(shortDay(found.dueDate), "neutral");
  if (days < 0) return make(`Overdue ${-days}d`, "danger");
  if (days === 0) return make("Today", "warning");
  if (days === 1) return make("Tomorrow", "neutral");
  return make(shortDay(found.dueDate), "neutral");
}

/** "p1".."p4" as Todoist's apps name them. */
export const flag = (priority: number) => `p${5 - priority}`;
/** Todoist's own colours: p1 red, p2 orange, p3 blue, p4 plain. */
export const priorityTone = (priority: number): Tone =>
  priority >= 4 ? "danger" : priority === 3 ? "warning" : priority === 2 ? "info" : "neutral";
/** The API number of "p1".."p4"; undefined for anything else. */
export const apiPriority = (word: string): number | undefined => {
  const at = ["p1", "p2", "p3", "p4"].indexOf(word);
  return at < 0 ? undefined : 4 - at;
};

export interface Task {
  /** What every request names. */
  id: string;
  content: string;
  description: string;
  /** Todoist's REST API lists only active tasks, so this is true only for an answer that says so. */
  done: boolean;
  labels: string[];
  /** 4 = urgent (p1) .. 1 = normal (p4). */
  priority: number;
  /** "YYYY-MM-DD" or "". */
  dueDate: string;
  /** The due date as Todoist wrote it ("every mon at 9"), or "". */
  dueString: string;
  /** "HH:MM" when the due date has a time, else "". */
  dueTime: string;
  recurring: boolean;
  projectId: string;
  parentId: string;
  comments: number;
  created: string;
  url: string;
}
export interface Project {
  id: string;
  name: string;
  color: string;
  favorite: boolean;
}
export interface Label {
  id: string;
  name: string;
  color: string;
  favorite: boolean;
}
export interface Comment {
  when: string;
  body: string;
}
/** What a list of tasks is of: the day views, one project or one label. */
export type Source =
  | { readonly kind: "today" }
  | { readonly kind: "upcoming" }
  | { readonly kind: "project"; readonly project: Project }
  | { readonly kind: "label"; readonly label: Label };

/** The wall-clock time of a due datetime: floating times as written, zoned ones in their timezone. */
function clock(datetime: string, timezone: string): string {
  if (datetime === "") return "";
  if (!/(Z|[+-]\d\d:?\d\d)$/u.test(datetime)) return datetime.slice(11, 16);
  if (Number.isNaN(Date.parse(datetime))) return "";
  try {
    return new Date(datetime).toLocaleTimeString("en-GB", {
      ...(timezone ? { timeZone: timezone } : { timeZone: "UTC" }),
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

export function task(value: unknown): Task | undefined {
  const raw = record(value);
  const id = text(raw["id"]);
  if (id === "") return undefined;
  const when = record(raw["due"]);
  const date = text(when["date"]);
  const priority = raw["priority"];
  const comments = raw["comment_count"];
  return {
    id,
    content: text(raw["content"]),
    description: text(raw["description"]),
    done: raw["is_completed"] === true,
    labels: list(raw["labels"]).filter((one): one is string => typeof one === "string"),
    priority: typeof priority === "number" && priority >= 1 && priority <= 4 ? priority : 1,
    dueDate: /^\d{4}-\d{2}-\d{2}/u.test(date) ? date.slice(0, 10) : "",
    dueString: text(when["string"]),
    dueTime: clock(text(when["datetime"]), text(when["timezone"])),
    recurring: when["is_recurring"] === true,
    projectId: text(raw["project_id"]),
    parentId: text(raw["parent_id"]),
    comments: typeof comments === "number" && Number.isSafeInteger(comments) ? comments : 0,
    created: text(raw["created_at"]),
    url: text(raw["url"]),
  };
}
export function project(value: unknown): Project | undefined {
  const raw = record(value);
  const id = text(raw["id"]);
  return id === ""
    ? undefined
    : {
        id,
        name: text(raw["name"]),
        color: text(raw["color"]),
        favorite: raw["is_favorite"] === true,
      };
}
export function label(value: unknown): Label | undefined {
  const raw = record(value);
  const id = text(raw["id"]);
  return id === ""
    ? undefined
    : {
        id,
        name: text(raw["name"]),
        color: text(raw["color"]),
        favorite: raw["is_favorite"] === true,
      };
}
export function comment(value: unknown): Comment | undefined {
  const raw = record(value);
  const body = text(raw["content"]);
  return body === "" ? undefined : { when: text(raw["posted_at"]), body };
}

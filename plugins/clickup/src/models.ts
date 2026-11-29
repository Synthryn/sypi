/**
 * Compact shapes built from ClickUp's REST v2 answers. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" here. Ids are strings; dates are epoch milliseconds in text.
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
/** An id: ClickUp sends them as text, but a number is accepted. */
const idOf = (value: unknown): string =>
  typeof value === "number" && Number.isSafeInteger(value) ? String(value) : text(value);
/** Epoch milliseconds from the text ClickUp sends (or a number); 0 for anything else. */
const millis = (value: unknown): number => {
  const ms = typeof value === "string" ? Number(value) : value;
  return typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0 ? ms : 0;
};

/** "2026-11-20 10:30" in UTC for an epoch; "" for no date. */
export const stamp = (ms: number): string =>
  ms > 0 ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "";
/** "11-21 09:00": a timestamp without the year. */
export const short = (ms: number) => stamp(ms).slice(5);

/** The calendar day of an epoch in a time zone ("2026-11-20"); UTC when the zone is unknown. */
export function dayIn(ms: number, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: zone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export interface Tag {
  readonly label: string;
  readonly tone: Tone;
}
/** "Dec 4" for "2025-12-04". */
const shortDay = (day: string) =>
  `${MONTHS[Number(day.slice(5, 7)) - 1] ?? ""} ${Number(day.slice(8, 10))}`;
/** How a due day reads against today: overdue counts days (danger), today is a warning, later is plain. */
export function due(day: string, done: boolean, today: string): Tag | undefined {
  if (day === "") return undefined;
  const days = Math.round(
    (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS,
  );
  if (done) return { label: shortDay(day), tone: "neutral" };
  if (days < 0) return { label: `Overdue ${-days}d`, tone: "danger" };
  if (days === 0) return { label: "Today", tone: "warning" };
  if (days === 1) return { label: "Tomorrow", tone: "neutral" };
  return { label: shortDay(day), tone: "neutral" };
}
/** Noon UTC of a "YYYY-MM-DD" day, in ms: the same calendar day in every zone from UTC-12 to UTC+11; NaN when not a date. */
export const noonOf = (day: string): number =>
  /^\d{4}-\d{2}-\d{2}$/u.test(day) ? Date.parse(`${day}T12:00:00Z`) : Number.NaN;

/** A tone for a status colour (`#6bc950`): by hue, grey when washed out. */
export function toneOf(hex: string): Tone {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/iu.exec(hex);
  if (!match) return "neutral";
  const [r, g, b] = [match[1], match[2], match[3]].map(
    (part) => parseInt(part ?? "0", 16) / 255,
  ) as [number, number, number];
  const high = Math.max(r, g, b);
  const span = high - Math.min(r, g, b);
  if (span < 0.15) return "neutral";
  const hue =
    ((high === r ? (g - b) / span : high === g ? 2 + (b - r) / span : 4 + (r - g) / span) * 60 +
      360) %
    360;
  if (hue < 20 || hue >= 340) return "danger";
  if (hue < 70) return "warning";
  if (hue < 170) return "success";
  return "info";
}
const PRIORITY: Readonly<Record<string, Tone>> = {
  urgent: "danger",
  high: "warning",
  normal: "info",
  low: "neutral",
};

export interface Status {
  readonly name: string;
  readonly tone: Tone;
  /** ClickUp's kind: open, custom, done or closed. */
  readonly type: string;
}
export interface Checklist {
  readonly name: string;
  readonly items: readonly { readonly name: string; readonly done: boolean }[];
}
export interface Task {
  id: string;
  name: string;
  status: Status;
  /** "urgent" .. "low", or "". */
  priority: string;
  /** "YYYY-MM-DD" in the account's zone, or "". */
  dueDay: string;
  due: Tag | undefined;
  assignees: string[];
  listId: string;
  listName: string;
  /** The parent task's id for a subtask, or "". */
  parent: string;
  description: string;
  created: number;
  url: string;
  subtasks: Task[];
  checklists: Checklist[];
}
export interface Team {
  id: string;
  name: string;
}
export interface Space {
  id: string;
  name: string;
}
/** A list; `folder` is the folder it sits in, "" for a folderless one. */
export interface ListRef {
  id: string;
  name: string;
  folder: string;
  /** Tasks in it, or -1 when ClickUp did not say. */
  count: number;
}
export interface Story {
  author: string;
  when: number;
  body: string;
}
export interface Me {
  id: string;
  name: string;
  zone: string;
}
/** A zone and a clock: what a task's due date is read against. */
export interface Clock {
  readonly zone: string;
  readonly now: number;
}

export function task(value: unknown, clock: Clock, subtasks = true): Task | undefined {
  const raw = record(value);
  const id = idOf(raw["id"]);
  if (id === "") return undefined;
  const state = record(raw["status"]);
  const type = text(state["type"]);
  const done = type === "done" || type === "closed";
  const ms = millis(raw["due_date"]);
  const dueDay = ms > 0 ? dayIn(ms, clock.zone) : "";
  const where = record(raw["list"]);
  const priority = text(record(raw["priority"])["priority"]).toLowerCase();
  return {
    id,
    name: text(raw["name"]),
    status: {
      name: text(state["status"]),
      tone: done ? "success" : toneOf(text(state["color"])),
      type,
    },
    priority,
    dueDay,
    due: due(dueDay, done, dayIn(clock.now, clock.zone)),
    assignees: list(raw["assignees"])
      .map((one) => text(record(one)["username"]))
      .filter(Boolean),
    listId: idOf(where["id"]),
    listName: text(where["name"]),
    parent: idOf(raw["parent"]),
    description: text(raw["text_content"]) || text(raw["description"]),
    created: millis(raw["date_created"]),
    url: text(raw["url"]),
    subtasks: subtasks ? list(raw["subtasks"]).flatMap((one) => task(one, clock, false) ?? []) : [],
    checklists: list(raw["checklists"]).map((one) => ({
      name: text(record(one)["name"]),
      items: list(record(one)["items"]).map((item) => ({
        name: text(record(item)["name"]),
        done: record(item)["resolved"] === true,
      })),
    })),
  };
}
/** A tag's tone for a task's priority. */
export const priorityTone = (name: string): Tone => PRIORITY[name] ?? "neutral";
export const done = (found: Task): boolean =>
  found.status.type === "done" || found.status.type === "closed";

export const team = (value: unknown): Team | undefined => {
  const raw = record(value);
  const id = idOf(raw["id"]);
  return id === "" ? undefined : { id, name: text(raw["name"]) };
};
export const space = (value: unknown): Space | undefined => {
  const raw = record(value);
  const id = idOf(raw["id"]);
  return id === "" ? undefined : { id, name: text(raw["name"]) };
};
export function listRef(value: unknown, folder = ""): ListRef | undefined {
  const raw = record(value);
  const id = idOf(raw["id"]);
  const count = raw["task_count"];
  return id === ""
    ? undefined
    : {
        id,
        name: text(raw["name"]),
        folder,
        count: typeof count === "number" && Number.isSafeInteger(count) ? count : -1,
      };
}
export function comment(value: unknown): Story | undefined {
  const raw = record(value);
  const body = text(raw["comment_text"]);
  return body === ""
    ? undefined
    : { author: text(record(raw["user"])["username"]), when: millis(raw["date"]), body };
}
export function me(value: unknown): Me | undefined {
  const raw = record(record(value)["user"]);
  const id = idOf(raw["id"]);
  return id === "" ? undefined : { id, name: text(raw["username"]), zone: text(raw["timezone"]) };
}
export function statuses(value: unknown): Status[] {
  return list(record(value)["statuses"]).flatMap((one) => {
    const raw = record(one);
    const name = text(raw["status"]);
    const type = text(raw["type"]);
    return name === ""
      ? []
      : [
          {
            name,
            type,
            tone: type === "done" || type === "closed" ? "success" : toneOf(text(raw["color"])),
          },
        ];
  });
}

/**
 * Compact shapes built from PagerDuty's REST v2 answers. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" (or 0) here.
 */
export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
/** Text cut to `max` characters with its line breaks kept. */
export const cut = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
/** The name PagerDuty gives a referenced object (its `summary`). */
const named = (value: unknown): string => text(record(value)["summary"]);

/** "2026-11-20 10:30" in UTC for an ISO timestamp; "" for anything else. */
export const stamp = (iso: string): string =>
  Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toISOString().slice(0, 16).replace("T", " ");
/** "12m", "3h", "2d": how long before `now` an ISO timestamp was; "" for anything else. */
export function ago(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 2880 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

export interface Incident {
  /** PagerDuty's id (`Q2K…`), what every request names. */
  id: string;
  /** The number people say aloud (`#1234`). */
  number: number;
  title: string;
  status: string;
  urgency: string;
  /** The priority's name (`P1`), or "". */
  priority: string;
  service: string;
  assignees: string[];
  policy: string;
  created: string;
  url: string;
}
export interface Entry {
  when: string;
  summary: string;
}
export interface Note {
  author: string;
  when: string;
  body: string;
}
export interface OnCall {
  policy: string;
  level: number;
  /** The schedule the shift comes from; "" for a user put straight on the policy. */
  schedule: string;
  who: string;
  /** When the shift ends; "" for no end. */
  until: string;
}

export function incident(value: unknown): Incident | undefined {
  const raw = record(value);
  const id = text(raw["id"]);
  if (id === "") return undefined;
  return {
    id,
    number: count(raw["incident_number"]),
    title: text(raw["title"]) || text(raw["summary"]),
    status: text(raw["status"]),
    urgency: text(raw["urgency"]),
    priority: named(raw["priority"]),
    service: named(raw["service"]),
    assignees: list(raw["assignments"])
      .map((one) => named(record(one)["assignee"]))
      .filter(Boolean),
    policy: named(raw["escalation_policy"]),
    created: text(raw["created_at"]),
    url: text(raw["html_url"]),
  };
}
export function entry(value: unknown): Entry | undefined {
  const raw = record(value);
  const summary = text(raw["summary"]);
  return summary === "" ? undefined : { when: text(raw["created_at"]), summary };
}
export function note(value: unknown): Note | undefined {
  const raw = record(value);
  const body = text(raw["content"]);
  return body === ""
    ? undefined
    : { author: named(raw["user"]), when: text(raw["created_at"]), body };
}
export function onCall(value: unknown): OnCall | undefined {
  const raw = record(value);
  const who = named(raw["user"]);
  return who === ""
    ? undefined
    : {
        policy: named(raw["escalation_policy"]),
        level: count(raw["escalation_level"]),
        schedule: named(raw["schedule"]),
        who,
        until: text(raw["end"]),
      };
}

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const STATUS: Readonly<Record<string, Tone>> = {
  triggered: "danger",
  acknowledged: "warning",
  resolved: "success",
};
export const statusTone = (status: string): Tone => STATUS[status] ?? "neutral";
export const urgencyTone = (urgency: string): Tone => (urgency === "high" ? "danger" : "neutral");
/** P1 is the loudest; any other priority name is informative only. */
export const priorityTone = (priority: string): Tone =>
  /^P1$/iu.test(priority) ? "danger" : /^P2$/iu.test(priority) ? "warning" : "info";

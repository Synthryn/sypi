/**
 * Compact shapes built from Plane's API objects. The host caps GET responses and Plane returns a
 * relation either as an id or, with `expand`, as an object: every field is optional on the wire and
 * falls back to "" here, and a relation given only as an id is resolved from the project's lists.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
const int = (value: unknown): number => (Number.isSafeInteger(value) ? (value as number) : 0);
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** The rows of a Plane list: `{results: [...]}` when paged, a bare array otherwise (members come nested). */
export const rows = (value: unknown): unknown[] =>
  Array.isArray(value) ? value.flat() : list(record(value)["results"]);

export interface Project {
  id: string;
  identifier: string;
  name: string;
  description: string;
}
export interface State {
  id: string;
  name: string;
  group: string;
  color: string;
  sequence: number;
}
export interface Person {
  id: string;
  name: string;
  email: string;
}
export interface Label {
  id: string;
  name: string;
}
export interface Item {
  id: string;
  /** Project id. */
  project: string;
  sequence: number;
  title: string;
  priority: string;
  /** The state's id, with its name and group when the response carried them. */
  state: { id: string; name: string; group: string };
  assignees: { id: string; name: string; email: string }[];
  labels: { id: string; name: string }[];
  targetDate: string;
  updatedAt: string;
  description: string;
}
export interface Cycle {
  id: string;
  name: string;
  status: string;
  start: string;
  end: string;
}
export interface Mod {
  id: string;
  name: string;
  status: string;
  start: string;
  end: string;
}
export interface Comment {
  author: string;
  body: string;
  createdAt: string;
}

export const project = (value: unknown): Project => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    identifier: text(raw["identifier"]),
    name: text(raw["name"]),
    description: text(raw["description"]),
  };
};
export const state = (value: unknown): State => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    name: text(raw["name"]),
    group: text(raw["group"]),
    color: text(raw["color"]),
    sequence: int(raw["sequence"]),
  };
};
export const person = (value: unknown): Person => {
  if (typeof value === "string") return { id: value, name: "", email: "" };
  const raw = record(value);
  const full = `${text(raw["first_name"])} ${text(raw["last_name"])}`.trim();
  return {
    id: text(raw["id"]),
    name: text(raw["display_name"]) || full,
    email: text(raw["email"]),
  };
};
/** A project member row is the user, or wraps it as `member`. */
export const member = (value: unknown): Person => {
  const raw = record(value);
  return person(
    raw["member"] !== undefined && typeof raw["member"] === "object" ? raw["member"] : value,
  );
};
export const label = (value: unknown): Label => {
  if (typeof value === "string") return { id: value, name: "" };
  const raw = record(value);
  return { id: text(raw["id"]), name: text(raw["name"]) };
};
export const cycle = (value: unknown): Cycle => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    name: text(raw["name"]),
    status: text(raw["status"]),
    start: text(raw["start_date"]).slice(0, 10),
    end: text(raw["end_date"]).slice(0, 10),
  };
};
export const planeModule = (value: unknown): Mod => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    name: text(raw["name"]),
    status: text(raw["status"]),
    start: text(raw["start_date"]).slice(0, 10),
    end: text(raw["target_date"]).slice(0, 10),
  };
};
export const item = (value: unknown): Item => {
  const raw = record(value);
  const st = raw["state"];
  const detail = record(st);
  const owner = raw["project"];
  return {
    id: text(raw["id"]),
    project: typeof owner === "string" ? owner : text(record(owner)["id"]),
    sequence: int(raw["sequence_id"]),
    title: text(raw["name"]),
    priority: text(raw["priority"]) || "none",
    state:
      typeof st === "string"
        ? { id: st, name: "", group: "" }
        : { id: text(detail["id"]), name: text(detail["name"]), group: text(detail["group"]) },
    assignees: list(raw["assignees"]).map(person),
    labels: list(raw["labels"]).map(label),
    targetDate: text(raw["target_date"]),
    updatedAt: text(raw["updated_at"]),
    description: text(raw["description_stripped"]) || text(raw["description"]),
  };
};
export const comment = (value: unknown): Comment => {
  const raw = record(value);
  const actor = person(raw["actor_detail"] ?? raw["actor"]);
  return {
    author: actor.name || actor.email,
    body: stripHtml(text(raw["comment_stripped"]) || text(raw["comment_html"])),
    createdAt: text(raw["created_at"]),
  };
};

/** Plane stores rich text as HTML; the model and the panel read plain text. */
export function stripHtml(html: string): string {
  return html
    .replaceAll(/<\s*(br|\/p|\/li|\/h[1-6])\s*\/?>/giu, "\n")
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}
const escape = (part: string) =>
  part.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/** Plain text as the HTML Plane takes: one paragraph per blank-line block, line breaks kept. */
export function toHtml(plain: string): string {
  return plain
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter((block) => block !== "")
    .map((block) => `<p>${escape(block).replaceAll("\n", "<br />")}</p>`)
    .join("");
}

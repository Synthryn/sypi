/**
 * Compact shapes built from Linear's GraphQL objects. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" (or an empty list) here.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** The nodes of a Linear connection. */
export const nodes = (value: unknown): unknown[] => list(record(value)["nodes"]);

/** Linear's priority numbers, by the names tools and settings use. */
export const PRIORITIES = ["none", "urgent", "high", "medium", "low"] as const;
/** The Linear priority number of a name in `PRIORITIES`, -1 for any other word. */
export const priorityIndex = (name: string): number =>
  PRIORITIES.findIndex((item) => item === name);
const priorityName = (value: unknown): string =>
  PRIORITIES[typeof value === "number" && Number.isSafeInteger(value) ? value : 0] ?? "none";

export interface Team {
  id: string;
  key: string;
  name: string;
  description: string;
}
export interface State {
  id: string;
  name: string;
  type: string;
  position: number;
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
export interface Cycle {
  id: string;
  number: number;
  name: string;
  start: string;
  end: string;
  active: boolean;
}
export interface Project {
  id: string;
  name: string;
  state: string;
  target: string;
}
export interface Issue {
  id: string;
  identifier: string;
  url: string;
  title: string;
  priority: string;
  state: { id: string; name: string; type: string };
  assignee: Person | undefined;
  labels: Label[];
  team: { id: string; key: string };
  project: string;
  cycle: string;
  dueDate: string;
  updatedAt: string;
  description: string;
}
export interface Comment {
  author: string;
  body: string;
  createdAt: string;
}

const int = (value: unknown): number => (Number.isSafeInteger(value) ? (value as number) : 0);

export const team = (value: unknown): Team => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    key: text(raw["key"]),
    name: text(raw["name"]),
    description: text(raw["description"]),
  };
};
export const state = (value: unknown): State => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    name: text(raw["name"]),
    type: text(raw["type"]),
    position: typeof raw["position"] === "number" ? raw["position"] : 0,
  };
};
export const person = (value: unknown): Person => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    name: text(raw["displayName"]) || text(raw["name"]),
    email: text(raw["email"]),
  };
};
export const label = (value: unknown): Label => {
  const raw = record(value);
  return { id: text(raw["id"]), name: text(raw["name"]) };
};
export const cycle = (value: unknown): Cycle => {
  const raw = record(value);
  const number = int(raw["number"]);
  return {
    id: text(raw["id"]),
    number,
    name: text(raw["name"]) || `Cycle ${number}`,
    start: text(raw["startsAt"]).slice(0, 10),
    end: text(raw["endsAt"]).slice(0, 10),
    active: raw["isActive"] === true,
  };
};
export const project = (value: unknown): Project => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    name: text(raw["name"]),
    state: text(raw["state"]),
    target: text(raw["targetDate"]),
  };
};
export const issue = (value: unknown): Issue => {
  const raw = record(value);
  const st = record(raw["state"]);
  const owner = record(raw["team"]);
  const assignee = raw["assignee"] ? person(raw["assignee"]) : undefined;
  const cycleName = raw["cycle"] ? cycle(raw["cycle"]).name : "";
  return {
    id: text(raw["id"]),
    identifier: text(raw["identifier"]),
    url: text(raw["url"]),
    title: text(raw["title"]),
    priority: priorityName(raw["priority"]),
    state: { id: text(st["id"]), name: text(st["name"]), type: text(st["type"]) },
    assignee,
    labels: nodes(raw["labels"]).map(label),
    team: { id: text(owner["id"]), key: text(owner["key"]) },
    project: text(record(raw["project"])["name"]),
    cycle: cycleName,
    dueDate: text(raw["dueDate"]),
    updatedAt: text(raw["updatedAt"]),
    description: text(raw["description"]),
  };
};
export const comment = (value: unknown): Comment => {
  const raw = record(value);
  const author = person(raw["user"]);
  return {
    author: author.name || author.email,
    body: text(raw["body"]),
    createdAt: text(raw["createdAt"]),
  };
};

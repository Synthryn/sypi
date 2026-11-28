/**
 * Compact shapes built from the service's REST objects. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" (or an empty list) here.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** Counts arrive as numbers or as decimal text. */
export const count = (value: unknown): number => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : 0;
};

export interface Project {
  id: string;
  slug: string;
  name: string;
  platform: string;
}
export interface Issue {
  id: string;
  shortId: string;
  title: string;
  culprit: string;
  permalink: string;
  level: string;
  status: string;
  events: number;
  users: number;
  firstSeen: string;
  lastSeen: string;
  project: { id: string; slug: string; name: string };
  /** Who the issue is assigned to; empty when nobody is. */
  assignee: string;
}
export interface Frame {
  file: string;
  absPath: string;
  fn: string;
  line: number;
  inApp: boolean;
  /** Lines the event itself carries around the failing one. */
  context: [number, string][];
}
export interface Event {
  id: string;
  title: string;
  date: string;
  environment: string;
  release: string;
  platform: string;
  user: string;
  /** The raised exception's type and message; empty for an event that is only a message. */
  type: string;
  value: string;
  /** Oldest call first, as the service sends them. */
  frames: Frame[];
  /** Exceptions in the chain besides the one shown. */
  chained: number;
}

const tag = (tags: unknown, key: string): string => {
  const found = list(tags).find((entry) => record(entry)["key"] === key);
  return text(record(found)["value"]);
};
const actor = (value: unknown): string => {
  const raw = record(value);
  return text(raw["name"]) || text(raw["email"]) || text(raw["username"]);
};

export const project = (value: unknown): Project => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    slug: text(raw["slug"]),
    name: text(raw["name"]),
    platform: text(raw["platform"]),
  };
};
export const issue = (value: unknown): Issue => {
  const raw = record(value);
  const owner = record(raw["project"]);
  const meta = record(raw["metadata"]);
  return {
    id: text(raw["id"]),
    shortId: text(raw["shortId"]),
    title: text(raw["title"]) || text(meta["type"]) || text(meta["value"]),
    culprit: text(raw["culprit"]),
    permalink: text(raw["permalink"]),
    level: text(raw["level"]),
    status: text(raw["status"]),
    events: count(raw["count"]),
    users: count(raw["userCount"]),
    firstSeen: text(raw["firstSeen"]),
    lastSeen: text(raw["lastSeen"]),
    project: { id: text(owner["id"]), slug: text(owner["slug"]), name: text(owner["name"]) },
    assignee: raw["assignedTo"] ? actor(raw["assignedTo"]) : "",
  };
};
export const frame = (value: unknown): Frame => {
  const raw = record(value);
  return {
    file: text(raw["filename"]),
    absPath: text(raw["absPath"]),
    fn: text(raw["function"]) || text(raw["module"]),
    line: count(raw["lineNo"]),
    inApp: raw["inApp"] === true,
    context: list(raw["context"]).flatMap((entry) => {
      const [number, code] = list(entry);
      return Number.isSafeInteger(number) && typeof code === "string"
        ? [[number as number, code] as [number, string]]
        : [];
    }),
  };
};
/** One event: its tags and, from the exception entry, the raised exception with its stack trace. */
export const event = (value: unknown): Event => {
  const raw = record(value);
  const exceptions = list(raw["entries"])
    .map(record)
    .filter((entry) => entry["type"] === "exception")
    .flatMap((entry) => list(record(entry["data"])["values"]).map(record));
  // The chain runs oldest first: the last one is the exception that was raised.
  const raised = exceptions.at(-1) ?? {};
  const release = raw["release"] ? text(record(raw["release"])["version"]) : "";
  const user = record(raw["user"]);
  return {
    id: text(raw["eventID"]) || text(raw["id"]),
    title: text(raw["title"]) || text(raw["message"]),
    date: text(raw["dateCreated"]),
    environment: tag(raw["tags"], "environment"),
    release: release || tag(raw["tags"], "release"),
    platform: text(raw["platform"]),
    user: text(user["email"]) || text(user["username"]) || text(user["id"]),
    type: text(raised["type"]),
    value: text(raised["value"]),
    frames: list(record(raised["stacktrace"])["frames"]).map(frame),
    chained: Math.max(0, exceptions.length - 1),
  };
};

/**
 * Compact shapes built from Jira's REST objects. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" (or an empty list) here.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export interface Person {
  /** Cloud: accountId; Data Center: the user name. */
  id: string;
  name: string;
  email: string;
}
export interface Status {
  name: string;
  /** The status category key: new, indeterminate or done. */
  category: string;
}
export interface Issue {
  key: string;
  url: string;
  summary: string;
  status: Status;
  priority: string;
  type: string;
  assignee: Person | undefined;
  labels: string[];
  project: string;
  dueDate: string;
  updatedAt: string;
  /** Description as Jira sent it: Atlassian document (Cloud) or wiki markup (Data Center). */
  description: unknown;
}
export interface Comment {
  author: string;
  /** As Jira sent it, like the description. */
  body: unknown;
  createdAt: string;
}
export interface Transition {
  id: string;
  name: string;
  /** The status the issue lands in. */
  to: Status;
}

export const person = (value: unknown): Person => {
  const raw = record(value);
  return {
    id: text(raw["accountId"]) || text(raw["name"]) || text(raw["key"]),
    name: text(raw["displayName"]) || text(raw["name"]),
    email: text(raw["emailAddress"]),
  };
};
export const status = (value: unknown): Status => {
  const raw = record(value);
  return {
    name: text(raw["name"]),
    category: text(record(raw["statusCategory"])["key"]),
  };
};
export const issue = (value: unknown, site: string): Issue => {
  const raw = record(value);
  const fields = record(raw["fields"]);
  const key = text(raw["key"]);
  return {
    key,
    url: key ? `${site}/browse/${key}` : "",
    summary: text(fields["summary"]),
    status: status(fields["status"]),
    priority: text(record(fields["priority"])["name"]),
    type: text(record(fields["issuetype"])["name"]),
    assignee: fields["assignee"] ? person(fields["assignee"]) : undefined,
    labels: list(fields["labels"]).filter((entry): entry is string => typeof entry === "string"),
    project: text(record(fields["project"])["key"]),
    dueDate: text(fields["duedate"]),
    updatedAt: text(fields["updated"]),
    description: fields["description"] ?? "",
  };
};
export const comment = (value: unknown): Comment => {
  const raw = record(value);
  const author = person(raw["author"]);
  return {
    author: author.name || author.email,
    body: raw["body"] ?? "",
    createdAt: text(raw["created"]),
  };
};
export const transition = (value: unknown): Transition => {
  const raw = record(value);
  return { id: text(raw["id"]), name: text(raw["name"]), to: status(raw["to"]) };
};

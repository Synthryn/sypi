import { LinearError, type Linear } from "./api.ts";
import type { Configuration } from "./config.ts";
import { PRIORITIES, priorityIndex, record, text } from "./models.ts";
import { names, str, teamOf, type Args } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  /** The description change as a unified diff, when the proposal edits one. */
  readonly diff: string | undefined;
  readonly query: string;
  readonly variables: Record<string, unknown>;
  /** The mutation's field in the response. */
  readonly field: string;
  /** What the server's answer says happened, in words. */
  readonly after: (payload: Record<string, unknown>) => string;
}
export const WRITES = ["linear.issue.create", "linear.issue.update", "linear.issue.comment"];

const CREATE =
  "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }";
const UPDATE =
  "mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { identifier url } } }";
const COMMENT =
  "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { url } } }";

const line = (label: string, value: string) => `${label}: ${value}`;

/** A unified diff of two texts by line: lines only in `before` lead with `-`, only in `after` with `+`. */
export function unified(before: string, after: string): string {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  // Longest common subsequence of lines; descriptions are short, and the table is capped.
  if (a.length * b.length > 250_000)
    return [...a.map((l) => `-${l}`), ...b.map((l) => `+${l}`)].join("\n");
  // lengths[i][j] is the length of the longest common run of lines of a[i..] and b[j..].
  const lengths = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  );
  const at = (i: number, j: number) => lengths[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (lengths[i] as number[])[j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(` ${a[i]}`);
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && at(i + 1, j) >= at(i, j + 1))) {
      out.push(`-${a[i++]}`);
    } else out.push(`+${b[j++]}`);
  }
  return out.join("\n");
}

const prioritySet = (value: string): number => {
  const at = priorityIndex(value);
  if (at < 0) throw new LinearError(`priority is one of ${PRIORITIES.join(", ")}`);
  return at;
};

async function createIssue(api: Linear, config: Configuration, args: Args): Promise<Staged> {
  const team = await teamOf(api, config, args);
  const title = str(args, "title") ?? "";
  if (title.trim() === "") throw new LinearError("title is required");
  const input: Record<string, unknown> = { teamId: team.id, title };
  const preview = [title];
  const description = str(args, "description");
  if (description) {
    input["description"] = description;
    preview.push("", description);
  }
  const state = str(args, "state");
  if (state) {
    const found = await api.resolveState(team.id, state);
    input["stateId"] = found.id;
    preview.push("", line("State", found.name));
  }
  const priority = str(args, "priority");
  if (priority) {
    input["priority"] = prioritySet(priority);
    preview.push(line("Priority", priority));
  }
  const assignee = str(args, "assignee");
  if (assignee) {
    const found = await api.resolveAssignee(team.id, assignee);
    input["assigneeId"] = found.id;
    preview.push(line("Assignee", found.name || found.email));
  }
  const labels = names(args, "labels");
  if (labels?.length) {
    const found = await api.resolveLabels(team.id, labels);
    input["labelIds"] = found.map((entry) => entry.id);
    preview.push(line("Labels", found.map((entry) => entry.name).join(", ")));
  }
  const project = str(args, "project");
  if (project) {
    const found = await api.resolveProject(team.id, project);
    input["projectId"] = found.id;
    preview.push(line("Project", found.name));
  }
  return {
    action: "Create issue",
    target: `${team.key} · ${team.name}`,
    preview: preview.join("\n"),
    diff: undefined,
    query: CREATE,
    variables: { input },
    field: "issueCreate",
    after: (payload) => {
      const identifier = text(record(payload["issue"])["identifier"]);
      return identifier ? `created ${identifier}` : "created";
    },
  };
}

async function updateIssue(api: Linear, _config: Configuration, args: Args): Promise<Staged> {
  const identifier = (str(args, "identifier") ?? "").toUpperCase();
  const { issue, truncated } = await api.issue(identifier, 1);
  const input: Record<string, unknown> = {};
  const preview: string[] = [];
  let diff: string | undefined;
  const title = str(args, "title");
  if (title !== undefined && title !== issue.title) {
    input["title"] = title;
    preview.push(line("Title", `${clipLine(issue.title, 80)} → ${clipLine(title, 80)}`));
  }
  const description = str(args, "description");
  if (description !== undefined && description !== issue.description) {
    if (truncated)
      throw new LinearError(
        "The current description was cut at the response cap, so the change cannot be previewed safely.",
      );
    input["description"] = description;
    diff = unified(issue.description, description);
    preview.push("Description changed.");
  }
  const state = str(args, "state");
  if (state) {
    const found = await api.resolveState(issue.team.id, state);
    if (found.id !== issue.state.id) {
      input["stateId"] = found.id;
      preview.push(line("State", `${issue.state.name || "?"} → ${found.name}`));
    }
  }
  const priority = str(args, "priority");
  if (priority && priority !== issue.priority) {
    input["priority"] = prioritySet(priority);
    preview.push(line("Priority", `${issue.priority} → ${priority}`));
  }
  const assignee = str(args, "assignee");
  if (assignee) {
    const none = ["none", "unassigned"].includes(assignee.trim().toLowerCase());
    const found = none ? undefined : await api.resolveAssignee(issue.team.id, assignee);
    input["assigneeId"] = found?.id ?? null;
    preview.push(
      line(
        "Assignee",
        `${issue.assignee?.name || "none"} → ${found ? found.name || found.email : "none"}`,
      ),
    );
  }
  const labels = names(args, "labels");
  if (labels) {
    const found = await api.resolveLabels(issue.team.id, labels);
    input["labelIds"] = found.map((entry) => entry.id);
    preview.push(
      line(
        "Labels",
        `${issue.labels.map((l) => l.name).join(", ") || "none"} → ${found.map((l) => l.name).join(", ") || "none"}`,
      ),
    );
  }
  const project = str(args, "project");
  if (project) {
    const found = await api.resolveProject(issue.team.id, project);
    input["projectId"] = found.id;
    preview.push(line("Project", `${issue.project || "none"} → ${found.name}`));
  }
  if (preview.length === 0)
    throw new LinearError(`${identifier} already looks like that; nothing to change.`);
  return {
    action: `Update ${identifier}`,
    target: `${identifier} · ${clipLine(issue.title, 100)}`,
    preview: preview.join("\n"),
    diff,
    query: UPDATE,
    variables: { id: issue.id, input },
    field: "issueUpdate",
    after: () => `updated ${identifier}`,
  };
}

async function commentOn(api: Linear, _config: Configuration, args: Args): Promise<Staged> {
  const identifier = (str(args, "identifier") ?? "").toUpperCase();
  const body = str(args, "body") ?? "";
  if (body.trim() === "") throw new LinearError("body is required");
  const { issue } = await api.issue(identifier, 1);
  return {
    action: `Comment on ${identifier}`,
    target: `${identifier} · ${clipLine(issue.title, 100)}${issue.url ? ` (${issue.url})` : ""}`,
    preview: body,
    diff: undefined,
    query: COMMENT,
    variables: { input: { issueId: issue.id, body } },
    field: "commentCreate",
    after: () => `commented on ${identifier}`,
  };
}

export function describeWrite(
  tool: string,
  args: Args,
  api: Linear,
  config: Configuration,
): Promise<Staged> {
  switch (tool) {
    case "linear.issue.create":
      return createIssue(api, config, args);
    case "linear.issue.update":
      return updateIssue(api, config, args);
    case "linear.issue.comment":
      return commentOn(api, config, args);
    default:
      throw new LinearError(`Unknown tool ${tool}`);
  }
}

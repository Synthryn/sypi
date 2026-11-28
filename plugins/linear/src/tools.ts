import { LinearError, type Linear } from "./api.ts";
import { TYPES, type Configuration } from "./config.ts";
import { PRIORITIES, type Comment, type Issue, type Team } from "./models.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What an issue view found, so the panel can show the issue it just read. */
  readonly detail?: Detail;
}
export interface Detail {
  readonly identifier: string;
  readonly issue: Issue;
  readonly comments: readonly Comment[];
}

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new LinearError(`${key} must be text`);
  return value;
}
export const integer = (args: Args, key: string, fallback: number): number => {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new LinearError(`${key} must be a positive integer`);
  return value as number;
};
export function names(args: Args, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
    throw new LinearError(`${key} must be a list of names`);
  return value as string[];
}

/** The team a call means: named, else the configured one, else the only team there is. */
export async function teamOf(api: Linear, config: Configuration, args: Args): Promise<Team> {
  const ref = str(args, "team") || config.team;
  if (ref) return api.resolveTeam(ref);
  const all = await api.teams();
  const only = all.length === 1 ? all[0] : undefined;
  if (!only)
    throw new LinearError(
      `Name the team (key or name): ${all.map((entry) => entry.key).join(", ")}.`,
    );
  return only;
}

function table(
  type: string,
  summary: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  truncated: boolean,
  notes: readonly string[] = [],
): ToolResult {
  return {
    output: {
      type,
      summary: clip(summary, 500),
      count: rows.length,
      truncated,
      columns: columns.slice(0, 12).map((column) => clip(column, 64)),
      rows: rows.slice(0, 50).map((row) => row.slice(0, 12).map((cell) => clip(cell, 300))),
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
  };
}
const dash = (value: string) => value || "–";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const tags = (issue: Issue) => issue.labels.map((l) => l.name || "?").join(", ");

/** Linear's IssueFilter for the filters of a list or search call; every filter is applied server side. */
export async function issueFilter(
  api: Linear,
  config: Configuration,
  args: Args,
): Promise<Record<string, unknown>> {
  const filter: Record<string, unknown> = {};
  const ref = str(args, "team") || config.team;
  if (ref) filter["team"] = { id: { eq: (await api.resolveTeam(ref)).id } };
  const state = str(args, "state")?.trim();
  if (state) {
    const type = state.toLowerCase().replace("cancelled", "canceled");
    filter["state"] = (TYPES as readonly string[]).includes(type)
      ? { type: { eq: type } }
      : { name: { eqIgnoreCase: state } };
  }
  const assignee = str(args, "assignee")?.trim();
  if (assignee) {
    const wanted = assignee.toLowerCase();
    filter["assignee"] =
      wanted === "me"
        ? { isMe: { eq: true } }
        : wanted === "none" || wanted === "unassigned"
          ? { null: true }
          : assignee.includes("@")
            ? { email: { eqIgnoreCase: assignee } }
            : {
                or: [
                  { name: { containsIgnoreCase: assignee } },
                  { displayName: { containsIgnoreCase: assignee } },
                ],
              };
  }
  const label = str(args, "label")?.trim();
  if (label) filter["labels"] = { some: { name: { eqIgnoreCase: label } } };
  const cycle = str(args, "cycle")?.trim();
  if (cycle) {
    const wanted = cycle.toLowerCase();
    filter["cycle"] =
      wanted === "current" || wanted === "active"
        ? { isActive: { eq: true } }
        : /^[0-9]+$/u.test(cycle)
          ? { number: { eq: Number(cycle) } }
          : { name: { eqIgnoreCase: cycle } };
  }
  const project = str(args, "project")?.trim();
  if (project) filter["project"] = { name: { containsIgnoreCase: project } };
  const priority = str(args, "priority");
  if (priority) filter["priority"] = { eq: PRIORITIES.indexOf(priority as never) };
  return filter;
}

function filterWords(args: Args): string {
  const used = ["team", "state", "assignee", "label", "cycle", "project", "priority"].flatMap(
    (key) => (typeof args[key] === "string" && args[key] !== "" ? [`${key}=${args[key]}`] : []),
  );
  return used.length === 0 ? "" : ` (${used.join(", ")})`;
}

const issueRows = (found: readonly Issue[]) =>
  found.map((entry) => [
    entry.identifier,
    entry.title,
    dash(entry.state.name),
    entry.priority,
    dash(entry.assignee?.name ?? ""),
    dash(tags(entry)),
  ]);
const ISSUE_COLUMNS = ["Issue", "Title", "State", "Priority", "Assignee", "Labels"];

async function viewIssue(api: Linear, config: Configuration, args: Args): Promise<ToolResult> {
  const identifier = (str(args, "identifier") ?? "").toUpperCase();
  const found = await api.issue(identifier, config.commentsShown);
  const { issue } = found;
  const notes: string[] = [];
  const shown = found.comments.slice(0, config.commentsShown);
  if (found.moreComments && config.commentsShown > 0)
    notes.push(`Showing the ${shown.length} newest comments.`);
  if (found.truncated)
    notes.push("The issue was cut at the response cap; some fields are missing.");
  const description =
    issue.description.length > config.descriptionChars
      ? `${issue.description.slice(0, config.descriptionChars - 1)}…`
      : issue.description;
  return {
    output: {
      type: "linear.issue",
      identifier: issue.identifier,
      url: issue.url,
      summary: clip(`${issue.identifier} ${issue.title}`, 500),
      text: description.slice(0, 4000),
      meta: [
        ["State", dash(issue.state.name)],
        ["Priority", issue.priority],
        ["Assignee", dash(issue.assignee?.name ?? "")],
        ["Labels", dash(tags(issue))],
        ["Project", dash(issue.project)],
        ["Cycle", dash(issue.cycle)],
        ["Due", dash(issue.dueDate)],
        ["Updated", dash(issue.updatedAt)],
        ["Link", dash(issue.url)],
      ].map(([k, v]) => ({ key: k ?? "", value: clip(v ?? "", 300) })),
      columns: ["Author", "When", "Comment"],
      rows: shown.map((c) => [clip(c.author, 100), c.createdAt.slice(0, 16), clip(c.body, 1000)]),
      truncated: found.truncated,
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
    detail: { identifier: issue.identifier, issue, comments: shown },
  };
}

export async function readTool(
  tool: string,
  args: Args,
  api: Linear,
  config: Configuration,
): Promise<ToolResult> {
  switch (tool) {
    case "linear.team.list": {
      const all = (await api.teams()).slice(0, integer(args, "limit", 20));
      return table(
        "linear.teams",
        `${plural(all.length, "team")}`,
        ["Key", "Name", "Description"],
        all.map((t) => [t.key, t.name, dash(t.description)]),
        false,
      );
    }
    case "linear.state.list": {
      const team = await teamOf(api, config, args);
      const states = await api.states(team.id);
      return table(
        "linear.states",
        `${plural(states.length, "state")} in ${team.key}`,
        ["State", "Type", "Order"],
        states.map((s, at) => [s.name, s.type, String(at + 1)]),
        false,
      );
    }
    case "linear.cycle.list": {
      const team = await teamOf(api, config, args);
      const cycles = await api.cycles(team.id, str(args, "view"));
      return table(
        "linear.cycles",
        `${plural(cycles.items.length, "cycle")} in ${team.key}`,
        ["Cycle", "Number", "Start", "End", "Active"],
        cycles.items.map((c) => [
          c.name,
          String(c.number),
          dash(c.start),
          dash(c.end),
          c.active ? "yes" : "",
        ]),
        cycles.truncated || cycles.more,
      );
    }
    case "linear.project.list": {
      const ref = str(args, "team") || config.team;
      const team = ref ? await api.resolveTeam(ref) : undefined;
      const projects = await api.projects(team?.id);
      return table(
        "linear.projects",
        `${plural(projects.items.length, "project")}${team ? ` in ${team.key}` : ""}`,
        ["Project", "State", "Target"],
        projects.items.map((p) => [p.name, dash(p.state), dash(p.target)]),
        projects.truncated || projects.more,
      );
    }
    case "linear.issue.list": {
      const limit = integer(args, "limit", config.limit);
      const found = await api.issues(await issueFilter(api, config, args), limit);
      return table(
        "linear.issues",
        `${plural(found.items.length, "issue")}${filterWords(args)}`,
        ISSUE_COLUMNS,
        issueRows(found.items),
        found.truncated,
        found.more ? [`More than ${limit} match; raise limit or narrow the filters.`] : [],
      );
    }
    case "linear.issue.search": {
      const query = str(args, "query") ?? "";
      const limit = integer(args, "limit", config.limit);
      const found = await api.search(query, await issueFilter(api, config, args), limit);
      return table(
        "linear.issues",
        `${plural(found.items.length, "match")} for “${query}”`,
        ISSUE_COLUMNS,
        issueRows(found.items),
        found.truncated,
        found.more ? [`More than ${limit} match; raise limit or narrow the filters.`] : [],
      );
    }
    case "linear.issue.view":
      return viewIssue(api, config, args);
    default:
      throw new LinearError(`Unknown tool ${tool}`);
  }
}

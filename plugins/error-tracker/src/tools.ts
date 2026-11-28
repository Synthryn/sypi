import { TrackerError, type IssueFilter, type Tracker } from "./api.ts";
import type { Configuration } from "./config.ts";
import { trace, type Trace, type Workspace } from "./frames.ts";
import type { Event, Issue } from "./models.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What an issue view found, so the panel can show the issue it just read. */
  readonly detail?: Detail;
}
export interface Detail {
  readonly issue: Issue;
  readonly event: Event | undefined;
  readonly trace: Trace;
}

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TrackerError(`${key} must be text`);
  return value;
}
export const integer = (args: Args, key: string, fallback: number): number => {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new TrackerError(`${key} must be a positive integer`);
  return value as number;
};
const dash = (value: string) => value || "–";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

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

/** The search a list sends: the call's own, else the configured one, narrowed to a release when one is named. */
export function searchOf(args: Args, config: Configuration): string {
  const release = str(args, "release")?.trim();
  return [
    (str(args, "query") ?? config.query).trim(),
    release ? `release:"${release.replaceAll('"', "")}"` : "",
  ]
    .filter((part) => part !== "")
    .join(" ");
}

/** The filters of a list or the panel: project, environment, search and paging, as the service takes them. */
export async function issueFilter(
  api: Tracker,
  config: Configuration,
  args: Args,
  limit: number,
): Promise<IssueFilter> {
  const ref = str(args, "project")?.trim() || config.project;
  return {
    projects: ref ? [await api.resolveProject(ref)] : [],
    environment: str(args, "environment")?.trim() ?? config.environment,
    query: searchOf(args, config),
    sort: str(args, "sort") ?? config.sort,
    statsPeriod: config.statsPeriod,
    limit,
  };
}

function filterWords(args: Args): string {
  const used = ["project", "environment", "release", "query"].flatMap((key) =>
    typeof args[key] === "string" && args[key] !== "" ? [`${key}=${args[key]}`] : [],
  );
  return used.length === 0 ? "" : ` (${used.join(", ")})`;
}

const issueRows = (found: readonly Issue[]) =>
  found.map((entry) => [
    entry.shortId || entry.id,
    entry.title,
    dash(entry.project.slug),
    dash(entry.level),
    String(entry.events),
    String(entry.users),
    dash(entry.lastSeen.slice(0, 16)),
    dash(entry.assignee),
  ]);
const ISSUE_COLUMNS = [
  "Issue",
  "Title",
  "Project",
  "Level",
  "Events",
  "Users",
  "Last seen",
  "Assignee",
];

/** One issue with its newest event and where that event failed. */
export async function read(
  api: Tracker,
  config: Configuration,
  workspace: Workspace | undefined,
  ref: string,
  environment: string,
): Promise<Detail & { truncated: boolean }> {
  const { issue, truncated } = await api.issue(ref);
  const latest = await api.latest(issue.id, environment);
  return {
    issue,
    event: latest?.event,
    trace: trace(latest?.event, config, workspace),
    truncated: truncated || latest?.truncated === true,
  };
}

async function viewIssue(
  api: Tracker,
  config: Configuration,
  workspace: Workspace | undefined,
  args: Args,
): Promise<ToolResult> {
  const ref = str(args, "issue") ?? "";
  const detail = await read(api, config, workspace, ref, str(args, "environment")?.trim() ?? "");
  const { issue, event, trace: found } = detail;
  const notes: string[] = [];
  if (!event) notes.push("The issue has no stored event, so there is no stack trace.");
  else if (found.rows.length === 0) notes.push("The newest event carries no stack trace.");
  if (event && event.chained > 0)
    notes.push(
      `The exception was raised while handling ${plural(event.chained, "other exception")}.`,
    );
  if (detail.truncated)
    notes.push("A response was cut at the size cap; some frames or fields are missing.");
  const where = { workspace: "the workspace file", event: "the event", none: "" }[found.source];
  const body = [
    found.header,
    ...(found.code
      ? [`Code from ${where}${found.rows[0] ? ` at ${found.rows[0].location}` : ""}:`, found.code]
      : []),
  ]
    .filter((part) => part !== "")
    .join("\n");
  return {
    output: {
      type: "errors.issue",
      identifier: issue.shortId || issue.id,
      url: issue.permalink,
      summary: clip(`${issue.shortId || issue.id} ${issue.title}`, 500),
      text: body.slice(0, 4000),
      meta: [
        ["Id", issue.id],
        ["Project", dash(issue.project.slug)],
        ["Status", dash(issue.status)],
        ["Level", dash(issue.level)],
        ["Events", String(issue.events)],
        ["Users", String(issue.users)],
        ["First seen", dash(issue.firstSeen)],
        ["Last seen", dash(issue.lastSeen)],
        ["Assignee", dash(issue.assignee)],
        ["Culprit", dash(issue.culprit)],
        ["Environment", dash(event?.environment ?? "")],
        ["Release", dash(event?.release ?? "")],
        ["Link", dash(issue.permalink)],
      ].map(([key, value]) => ({ key: key ?? "", value: clip(value ?? "", 300) })),
      columns: ["Function", "Location", "Workspace file"],
      rows: found.rows
        .slice(0, 30)
        .map((row) => [
          clip(row.fn || "?", 200),
          clip(row.location, 400),
          clip(row.path ?? "–", 400),
        ]),
      truncated: detail.truncated,
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
    detail,
  };
}

export async function readTool(
  tool: string,
  args: Args,
  api: Tracker,
  config: Configuration,
  workspace: Workspace | undefined,
): Promise<ToolResult> {
  switch (tool) {
    case "errors.project.list": {
      const all = (await api.projects()).slice(0, integer(args, "limit", 50));
      return table(
        "errors.projects",
        plural(all.length, "project"),
        ["Slug", "Name", "Platform"],
        all.map((entry) => [entry.slug, entry.name, dash(entry.platform)]),
        false,
      );
    }
    case "errors.issue.list": {
      const limit = integer(args, "limit", config.limit);
      const found = await api.issues(await issueFilter(api, config, args, limit));
      return table(
        "errors.issues",
        `${plural(found.items.length, "issue")}${filterWords(args)}`,
        ISSUE_COLUMNS,
        issueRows(found.items),
        found.truncated,
        found.more ? [`More than ${limit} match; raise limit or narrow the filters.`] : [],
      );
    }
    case "errors.issue.view":
      return viewIssue(api, config, workspace, args);
    case "errors.event.list": {
      const limit = integer(args, "limit", config.limit);
      const { issue } = await api.issue(str(args, "issue") ?? "");
      const found = await api.events(
        issue.id,
        str(args, "environment")?.trim() ?? config.environment,
        limit,
      );
      return table(
        "errors.events",
        `${plural(found.items.length, "event")} of ${issue.shortId || issue.id}`,
        ["Event", "When", "Environment", "Release", "User", "Title"],
        found.items.map((entry) => [
          entry.id.slice(0, 12),
          dash(entry.date.slice(0, 19)),
          dash(entry.environment),
          dash(entry.release),
          dash(entry.user),
          entry.title,
        ]),
        found.truncated,
        found.more ? [`More than ${limit} events; raise limit.`] : [],
      );
    }
    default:
      throw new TrackerError(`Unknown tool ${tool}`);
  }
}

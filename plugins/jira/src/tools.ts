import { JiraError, type Jira } from "./api.ts";
import { MINE, type Configuration } from "./config.ts";
import { toMarkdown } from "./markup.ts";
import type { Issue } from "./models.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What an issue view found, so the panel can show the issue it just read. */
  readonly detail?: Detail;
}
export interface Detail {
  readonly key: string;
  readonly issue: Issue;
  /** The description as markdown. */
  readonly description: string;
  readonly comments: readonly { author: string; createdAt: string; body: string }[];
}

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new JiraError(`${key} must be text`);
  return value;
}
export const integer = (args: Args, key: string, fallback: number): number => {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new JiraError(`${key} must be a positive integer`);
  return value as number;
};
export function names(args: Args, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
    throw new JiraError(`${key} must be a list of names`);
  return value as string[];
}

const dash = (value: string) => value || "–";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const quoted = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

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

/** The JQL a search call means: its own JQL, a named preset, words in the text, or my open issues. */
export function jqlOf(config: Configuration, args: Args): { jql: string; label: string } {
  const jql = str(args, "jql")?.trim();
  const preset = str(args, "preset")?.trim();
  const words = str(args, "text")?.trim();
  if ([jql, preset, words].filter(Boolean).length > 1)
    throw new JiraError("Pass only one of jql, preset and text.");
  if (jql) return { jql, label: jql };
  if (preset) {
    const found = Object.entries(config.jqlPresets).find(
      ([name]) => name.toLowerCase() === preset.toLowerCase(),
    );
    if (!found)
      throw new JiraError(
        `No preset “${preset}”. Presets: ${Object.keys(config.jqlPresets).join(", ") || "none set (jqlPresets in the package settings)"}.`,
      );
    return { jql: found[1], label: found[0] };
  }
  if (words)
    return {
      jql: `${config.project ? `project = ${config.project} AND ` : ""}text ~ ${quoted(words)} ORDER BY updated DESC`,
      label: `“${words}”`,
    };
  return { jql: MINE, label: "My open issues" };
}

const ISSUE_COLUMNS = ["Key", "Summary", "Status", "Priority", "Type", "Assignee", "Labels"];
export const issueRows = (found: readonly Issue[]) =>
  found.map((entry) => [
    entry.key,
    entry.summary,
    dash(entry.status.name),
    dash(entry.priority),
    dash(entry.type),
    dash(entry.assignee?.name ?? ""),
    dash(entry.labels.join(", ")),
  ]);

/** An issue with its description and newest comments rendered as markdown. */
export async function readIssue(
  api: Jira,
  config: Configuration,
  key: string,
): Promise<{ detail: Detail; moreComments: boolean; truncated: boolean }> {
  const found = await api.issue(key.toUpperCase(), config.commentsShown);
  return {
    detail: {
      key: found.issue.key,
      issue: found.issue,
      description: toMarkdown(found.issue.description),
      comments: found.comments
        .slice(0, config.commentsShown)
        .map((c) => ({ author: c.author, createdAt: c.createdAt, body: toMarkdown(c.body) })),
    },
    moreComments: found.moreComments,
    truncated: found.truncated,
  };
}

async function viewIssue(api: Jira, config: Configuration, args: Args): Promise<ToolResult> {
  const found = await readIssue(api, config, str(args, "key") ?? "");
  const { detail } = found;
  const { issue } = detail;
  const notes: string[] = [];
  if (found.moreComments && config.commentsShown > 0)
    notes.push(`Showing the ${detail.comments.length} newest comments.`);
  if (found.truncated)
    notes.push("The issue was cut at the response cap; some fields are missing.");
  const description =
    detail.description.length > config.descriptionChars
      ? `${detail.description.slice(0, config.descriptionChars - 1)}…`
      : detail.description;
  return {
    output: {
      type: "jira.issue",
      key: issue.key,
      url: issue.url,
      summary: clip(`${issue.key} ${issue.summary}`, 500),
      text: description.slice(0, 4000),
      meta: [
        ["Status", dash(issue.status.name)],
        ["Type", dash(issue.type)],
        ["Priority", dash(issue.priority)],
        ["Assignee", dash(issue.assignee?.name ?? "")],
        ["Labels", dash(issue.labels.join(", "))],
        ["Project", dash(issue.project)],
        ["Due", dash(issue.dueDate)],
        ["Updated", dash(issue.updatedAt)],
        ["Link", dash(issue.url)],
      ].map(([k, v]) => ({ key: k ?? "", value: clip(v ?? "", 300) })),
      columns: ["Author", "When", "Comment"],
      rows: detail.comments.map((c) => [
        clip(c.author, 100),
        c.createdAt.slice(0, 16),
        clip(c.body, 1000),
      ]),
      truncated: found.truncated,
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
    detail,
  };
}

export async function readTool(
  tool: string,
  args: Args,
  api: Jira,
  config: Configuration,
): Promise<ToolResult> {
  switch (tool) {
    case "jira_search": {
      const { jql, label } = jqlOf(config, args);
      const limit = Math.min(integer(args, "limit", config.limit), 20);
      const found = await api.search(jql, limit);
      return table(
        "jira.issues",
        `${plural(found.items.length, "issue")}: ${label}`,
        ISSUE_COLUMNS,
        issueRows(found.items),
        found.truncated,
        found.more ? [`More than ${limit} match; raise limit or narrow the query.`] : [],
      );
    }
    case "jira_get":
      return viewIssue(api, config, args);
    default:
      throw new JiraError(`Unknown tool ${tool}`);
  }
}

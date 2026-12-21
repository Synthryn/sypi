import { JiraError, type Jira } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Opened, Results, Row } from "./panel.ts";
import { readIssue, type Detail } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

/** Statuses the panel lists first: work in progress, then to do, then anything else, then done. */
const RANK: Readonly<Record<string, number>> = { indeterminate: 0, new: 1, done: 3 };

/** The issues a JQL query finds, grouped by status. */
export async function run(
  api: Jira,
  config: Configuration,
  jql: string,
  label: string,
): Promise<Results> {
  const found = await api.search(jql, config.panelFetch);
  const groups = new Map<string, { order: number; rows: Row[] }>();
  for (const entry of found.items) {
    const key = entry.status.name || "No status";
    const group = groups.get(key) ?? { order: RANK[entry.status.category] ?? 2, rows: [] };
    group.rows.push({ identifier: entry.key, title: entry.summary, priority: entry.priority });
    groups.set(key, group);
  }
  return {
    label,
    jql,
    more: found.more,
    sections: [...groups.entries()]
      .toSorted((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]))
      .map(([name, group]) => ({
        label: name,
        total: group.rows.length,
        rows: group.rows.slice(0, config.panelItems),
      })),
  };
}

/** An issue with what the panel shows of it, and the moves open to it. */
export async function opened(api: Jira, config: Configuration, detail: Detail): Promise<Opened> {
  const { issue } = detail;
  let unavailable: string | undefined;
  const moves = await api.transitions(issue.key).catch((error) => {
    unavailable = error instanceof Error ? error.message : String(error);
    return [];
  });
  return {
    identifier: detail.key,
    title: issue.summary,
    url: issue.url,
    state: issue.status.name,
    stateType: issue.status.category,
    priority: issue.priority,
    facts: [
      issue.assignee?.name || issue.assignee?.email || "unassigned",
      ...(issue.type ? [issue.type] : []),
      ...(issue.labels.length > 0 ? [issue.labels.join(", ")] : []),
      ...(issue.dueDate ? [`due ${issue.dueDate}`] : []),
      ...(unavailable === undefined ? [] : [`moves unavailable: ${clipLine(unavailable, 120)}`]),
    ],
    description: clipLine(detail.description, Math.min(config.descriptionChars, 800)),
    comments: detail.comments.map((c) => clipLine(`${c.author}: ${c.body}`, 300)),
    moves: moves.map((entry) => entry.name).slice(0, 10),
  };
}

export async function read(api: Jira, config: Configuration, key: string): Promise<Detail> {
  const { detail } = await readIssue(api, config, key);
  if (detail.key === "") throw new JiraError(`Issue ${key} was not found.`);
  return detail;
}

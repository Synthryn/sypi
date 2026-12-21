import { LinearError, type Linear } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Opened, Row, Section } from "./panel.ts";
import { readTool, type Detail } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

/** My open issues grouped by state, the states ordered by the configured open types. */
export async function mine(api: Linear, config: Configuration): Promise<Section[]> {
  const found = await api.assigned(config.openTypes, config.panelFetch);
  const groups = new Map<string, { order: number; rows: Row[] }>();
  for (const entry of found.items) {
    const key = entry.state.name || entry.state.type;
    const group = groups.get(key) ?? {
      order: config.openTypes.indexOf(entry.state.type),
      rows: [],
    };
    group.rows.push({
      identifier: entry.identifier,
      title: entry.title,
      priority: entry.priority,
    });
    groups.set(key, group);
  }
  return [...groups.entries()]
    .toSorted((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]))
    .map(([label, group]) => ({
      label,
      total: group.rows.length,
      rows: group.rows.slice(0, config.panelItems),
    }));
}

/** An issue with what the panel shows of it, and the states it can move to. */
export async function opened(api: Linear, config: Configuration, detail: Detail): Promise<Opened> {
  const { issue } = detail;
  let unavailable: string | undefined;
  const states = await api.states(issue.team.id).catch((error) => {
    unavailable = error instanceof Error ? error.message : String(error);
    return [];
  });
  const person = issue.assignee?.name || issue.assignee?.email;
  return {
    identifier: detail.identifier,
    title: issue.title,
    url: issue.url,
    state: issue.state.name,
    stateType: issue.state.type,
    priority: issue.priority,
    facts: [
      person || "unassigned",
      ...(issue.labels.length > 0 ? [issue.labels.map((l) => l.name).join(", ")] : []),
      ...(issue.project ? [issue.project] : []),
      ...(issue.cycle ? [issue.cycle] : []),
      ...(unavailable === undefined ? [] : [`states unavailable: ${clipLine(unavailable, 120)}`]),
    ],
    description: clipLine(issue.description, Math.min(config.descriptionChars, 800)),
    comments: detail.comments.map((c) => clipLine(`${c.author}: ${c.body}`, 300)),
    moves: states
      .filter((entry) => entry.id !== issue.state.id)
      .map((entry) => entry.name)
      .slice(0, 10),
  };
}
export async function read(
  api: Linear,
  config: Configuration,
  identifier: string,
): Promise<Detail> {
  const result = await readTool("linear.issue.view", { identifier }, api, config);
  if (!result.detail) throw new LinearError(`Issue ${identifier} was not found.`);
  return result.detail;
}

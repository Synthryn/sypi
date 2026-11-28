import { PlaneError, type Plane } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Opened, Row, Section } from "./panel.ts";
import { clip, identifierOf, readTool, scan, type Detail } from "./tools.ts";

/** My open items grouped by state: scans up to `panelProjects` projects. */
export async function mine(api: Plane, config: Configuration): Promise<Section[]> {
  const projects = await api.projects();
  const groups = new Map<string, { order: number; rows: Row[] }>();
  for (const project of projects.slice(0, config.panelProjects)) {
    const found = await scan(
      api,
      config,
      project,
      { state: undefined, assignee: "me", label: undefined, priority: undefined },
      1000,
    );
    for (const entry of found.items) {
      const order = config.openGroups.indexOf(entry.state.group);
      if (order < 0) continue;
      const key = entry.state.name || entry.state.group;
      const group = groups.get(key) ?? { order, rows: [] };
      group.rows.push({
        identifier: identifierOf(projects, { ...entry, project: project.id }),
        title: entry.title,
        priority: entry.priority,
      });
      groups.set(key, group);
    }
  }
  return [...groups.entries()]
    .toSorted((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]))
    .map(([label, group]) => ({
      label,
      total: group.rows.length,
      rows: group.rows.slice(0, config.panelItems),
    }));
}

/** An item with what the panel shows of it, and the states it can move to. */
export async function opened(api: Plane, config: Configuration, detail: Detail): Promise<Opened> {
  const { item } = detail;
  const states = await api.states(item.project).catch(() => []);
  const people = item.assignees.map((p) => p.name || p.email).filter((name) => name !== "");
  return {
    identifier: detail.identifier,
    title: item.title,
    state: item.state.name,
    facts: [
      item.state.name || "no state",
      `priority ${item.priority}`,
      people.length > 0 ? people.join(", ") : "unassigned",
      ...(item.labels.length > 0 ? [item.labels.map((l) => l.name).join(", ")] : []),
    ],
    description: clip(item.description, Math.min(config.descriptionChars, 800)),
    comments: detail.comments.map((c) => clip(`${c.author}: ${c.body}`, 300)),
    moves: states
      .filter((entry) => entry.id !== item.state.id)
      .map((entry) => entry.name)
      .slice(0, 10),
  };
}
export async function read(api: Plane, config: Configuration, identifier: string): Promise<Detail> {
  const result = await readTool("plane.item.view", { identifier }, api, config);
  if (!result.detail) throw new PlaneError(`Work item ${identifier} was not found.`);
  return result.detail;
}

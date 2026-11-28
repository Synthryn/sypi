import type { Tracker } from "./api.ts";
import { STATUSES, type Configuration } from "./config.ts";
import type { Opened, Section } from "./panel.ts";
import { clip, issueFilter, type Detail } from "./tools.ts";

const bytes = (value: string) => Buffer.byteLength(value);
const date = (value: string) => value.slice(0, 10);
/** Room in a node id after `client:insert:`. */
const FIX_BYTES = 240 - bytes("client:insert:");

/** Unresolved issues grouped by project, the busiest project first; `project` narrows it to one. */
export async function mine(
  api: Tracker,
  config: Configuration,
  project: string,
): Promise<Section[]> {
  const found = await api.issues(
    await issueFilter(api, config, project === "" ? {} : { project }, config.panelFetch),
  );
  const groups = new Map<
    string,
    { issues: number; events: number; rows: Section["rows"][number][] }
  >();
  for (const entry of found.items) {
    const name = entry.project.slug || "unknown";
    const group = groups.get(name) ?? { issues: 0, events: 0, rows: [] };
    group.issues += 1;
    group.events += entry.events;
    group.rows.push({
      id: entry.id,
      shortId: entry.shortId || entry.id,
      title: entry.title,
      events: entry.events,
    });
    groups.set(name, group);
  }
  return [...groups.entries()]
    .toSorted((a, b) => b[1].events - a[1].events || a[0].localeCompare(b[0]))
    .map(([name, group]) => ({
      project: name,
      issues: group.issues,
      events: group.events,
      rows: group.rows.slice(0, config.panelItems),
    }));
}

/** The request to fix an issue, cut to fit the id of the button that inserts it. */
export function fixRequest(detail: Detail, config: Configuration): string {
  const { issue } = detail;
  const top = detail.trace.rows[0];
  const fill = (title: string) =>
    config.fixTemplate
      .replaceAll("{id}", issue.shortId || issue.id)
      .replaceAll("{project}", issue.project.slug || "the project")
      .replaceAll("{title}", title)
      .replaceAll("{culprit}", issue.culprit || "unknown")
      .replaceAll(
        "{frame}",
        top ? (top.path ? `${top.path}:${top.line}` : top.location) : "an unknown place",
      )
      .replaceAll("{count}", String(issue.events))
      .replaceAll("{level}", issue.level || "error")
      .replaceAll("{link}", issue.permalink);
  let title = clip(issue.title, 200);
  while (title.length > 1 && bytes(fill(title)) > FIX_BYTES)
    title = `${title.slice(0, Math.floor(title.length * 0.8))}…`;
  return fill(title);
}

/** An issue with what the panel shows of it. */
export function opened(config: Configuration, detail: Detail): Opened {
  const { issue, event, trace } = detail;
  const top = trace.rows[0];
  return {
    id: issue.id,
    shortId: issue.shortId || issue.id,
    title: issue.title,
    url: issue.permalink,
    level: issue.level,
    status: issue.status,
    badges: [`${issue.events} events`, `${issue.users} users`],
    facts: [
      issue.project.slug,
      issue.assignee || "unassigned",
      ...(issue.firstSeen ? [`first ${date(issue.firstSeen)}`] : []),
      ...(issue.lastSeen ? [`last ${date(issue.lastSeen)}`] : []),
      ...(event?.environment ? [event.environment] : []),
      ...(event?.release ? [event.release] : []),
    ],
    header: trace.header,
    origin:
      trace.source === "workspace" && top?.path
        ? `${top.path}:${top.line} in your workspace`
        : top
          ? `${top.location}, as the event recorded it (that file is not in your workspace)`
          : "",
    code: trace.code,
    language: trace.language,
    frames: trace.rows.map((row) =>
      clip(`${row.fn || "?"}  ${row.location}${row.path ? `  → ${row.path}` : ""}`, 160),
    ),
    open: trace.rows.flatMap((row) => (row.path ? [{ path: row.path, line: row.line }] : [])),
    fix: fixRequest(detail, config),
    moves: STATUSES.filter((status) => status !== issue.status),
  };
}

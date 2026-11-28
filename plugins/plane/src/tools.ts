import { PlaneError, type Plane } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Comment, Item, Project } from "./models.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What an item view found, so the panel can show the item it just read. */
  readonly detail?: Detail;
}
export interface Detail {
  readonly identifier: string;
  readonly item: Item;
  readonly comments: readonly Comment[];
}

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new PlaneError(`${key} must be text`);
  return value;
}
export const integer = (args: Args, key: string, fallback: number): number => {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new PlaneError(`${key} must be a positive integer`);
  return value as number;
};
export function names(args: Args, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
    throw new PlaneError(`${key} must be a list of names`);
  return value as string[];
}
export const itemUrl = (config: Configuration, identifier: string) =>
  `${config.baseUrl}/${encodeURIComponent(config.workspace)}/browse/${encodeURIComponent(identifier)}/`;

export const identifierOf = (projects: readonly Project[], item: Item): string => {
  const known = projects.find((entry) => entry.id === item.project)?.identifier;
  return known ? `${known}-${item.sequence}` : `#${item.sequence}`;
};

/** The project a call means: named, else the configured one, else the only project there is. */
export async function projectOf(api: Plane, config: Configuration, args: Args): Promise<Project> {
  const ref = str(args, "project") || config.project;
  if (ref) return api.resolveProject(ref);
  const all = await api.projects();
  const only = all.length === 1 ? all[0] : undefined;
  if (!only)
    throw new PlaneError(
      `Name the project (identifier or name): ${all.map((entry) => entry.identifier).join(", ")}.`,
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

/** The people and labels of an item as one line each. */
const people = (item: Item) => item.assignees.map((p) => p.name || p.email || "?").join(", ");
const tags = (item: Item) => item.labels.map((l) => l.name || "?").join(", ");

export interface Match {
  readonly state: string | undefined;
  readonly assignee: string | undefined;
  readonly label: string | undefined;
  readonly priority: string | undefined;
}
const lower = (value: string) => value.trim().toLowerCase();
/** Whether an item passes the filters; `me` is the key's own user id. */
export function matches(item: Item, filter: Match, me: string | undefined): boolean {
  if (filter.state) {
    const wanted = lower(filter.state);
    if (lower(item.state.name) !== wanted && lower(item.state.group) !== wanted) return false;
  }
  if (filter.priority && item.priority !== filter.priority) return false;
  if (filter.label && !item.labels.some((entry) => lower(entry.name) === lower(filter.label ?? "")))
    return false;
  if (filter.assignee) {
    const wanted = lower(filter.assignee);
    const mine = wanted === "me";
    if (
      !item.assignees.some((entry) =>
        mine
          ? entry.id === me
          : lower(entry.name).includes(wanted) ||
            lower(entry.email) === wanted ||
            entry.id === filter.assignee,
      )
    )
      return false;
  }
  return true;
}

/** Items matching `filter` in one project, scanning at most `scanPages` pages for `limit` hits. */
export async function scan(
  api: Plane,
  config: Configuration,
  project: Project,
  filter: Match,
  limit: number,
  only?: ReadonlySet<string>,
): Promise<{ items: Item[]; more: boolean; truncated: boolean }> {
  const me = filter.assignee?.trim().toLowerCase() === "me" ? (await api.me()).id : undefined;
  const found: Item[] = [];
  let cursor: string | undefined;
  let truncated = false;
  for (let pages = 0; pages < config.scanPages; pages++) {
    const page = await api.workItems(project.id, config.perPage, cursor);
    truncated ||= page.truncated;
    const complete = await Promise.all(
      page.items.map((entry) => api.complete({ ...entry, project: project.id })),
    );
    for (const entry of complete)
      if ((only === undefined || only.has(entry.id)) && matches(entry, filter, me))
        found.push(entry);
    cursor = page.next;
    if (found.length >= limit || cursor === undefined) break;
  }
  return { items: found.slice(0, limit), more: cursor !== undefined, truncated };
}

async function listItems(api: Plane, config: Configuration, args: Args): Promise<ToolResult> {
  const limit = integer(args, "limit", config.limit);
  const named = str(args, "project") || config.project;
  const everything = await api.projects();
  const notes: string[] = [];
  let projects: Project[];
  if (named) projects = [await api.resolveProject(named)];
  else {
    projects = everything.slice(0, config.panelProjects);
    if (everything.length > projects.length)
      notes.push(
        `Only the first ${projects.length} of ${everything.length} projects were scanned; name a project.`,
      );
  }
  const filter: Match = {
    state: str(args, "state"),
    assignee: str(args, "assignee"),
    label: str(args, "label"),
    priority: str(args, "priority"),
  };
  const cycle = str(args, "cycle");
  const mod = str(args, "module");
  if ((cycle || mod) && projects.length !== 1)
    throw new PlaneError("A cycle or module filter needs one project: pass project.");
  let only: Set<string> | undefined;
  let truncated = false;
  const [first] = projects;
  if (first && (cycle || mod)) {
    const kind = cycle ? "cycle" : "module";
    const wanted = (cycle ?? mod ?? "").trim().toLowerCase();
    const options = cycle
      ? (await api.cycles(first.id, "all")).items
      : (await api.modules(first.id)).items;
    const hit = options.find((entry) => entry.id === wanted || entry.name.toLowerCase() === wanted);
    if (!hit)
      throw new PlaneError(
        `No ${kind} “${cycle ?? mod}”. ${plural(options.length, kind)}: ${options.map((o) => o.name).join(", ")}.`,
      );
    const inside = await api.membersOf(first.id, kind, hit.id);
    only = new Set(inside.ids);
    truncated = inside.truncated;
  }
  const rows: string[][] = [];
  for (const project of projects) {
    if (rows.length >= limit) break;
    const found = await scan(api, config, project, filter, limit - rows.length, only);
    truncated ||= found.truncated;
    if (found.more && found.items.length < limit - rows.length + found.items.length)
      notes.push(
        `${project.identifier}: only the latest ${config.scanPages * config.perPage} items were scanned.`,
      );
    for (const entry of found.items)
      rows.push([
        identifierOf(everything, { ...entry, project: project.id }),
        entry.title,
        dash(entry.state.name),
        entry.priority,
        dash(people(entry)),
        dash(tags(entry)),
      ]);
  }
  const where = projects.length === 1 ? ` in ${projects[0]?.identifier ?? ""}` : "";
  return table(
    "plane.items",
    `${plural(rows.length, "work item")}${where}${filterWords(args)}`,
    ["Item", "Title", "State", "Priority", "Assignees", "Labels"],
    rows,
    truncated,
    notes,
  );
}
function filterWords(args: Args): string {
  const used = ["state", "assignee", "label", "cycle", "module", "priority"].flatMap((key) =>
    typeof args[key] === "string" && args[key] !== "" ? [`${key}=${String(args[key])}`] : [],
  );
  return used.length === 0 ? "" : ` (${used.join(", ")})`;
}

async function viewItem(api: Plane, config: Configuration, args: Args): Promise<ToolResult> {
  const identifier = (str(args, "identifier") ?? "").toUpperCase();
  const found = await api.itemByIdentifier(identifier);
  const item = await api.complete(found.item);
  const notes: string[] = [];
  const comments = await api
    .comments(item.project, item.id, Math.max(config.commentsShown, 1))
    .catch((error: unknown) => {
      notes.push(`Comments unavailable: ${String(error)}`);
      return { items: [], next: undefined, truncated: false };
    });
  const shown = comments.items.slice(0, config.commentsShown);
  if (comments.next !== undefined && config.commentsShown > 0)
    notes.push(`Showing the ${shown.length} newest comments.`);
  if (found.truncated) notes.push("The item was cut at the response cap; some fields are missing.");
  const text =
    item.description.length > config.descriptionChars
      ? `${item.description.slice(0, config.descriptionChars - 1)}…`
      : item.description;
  const key = identifier;
  return {
    output: {
      type: "plane.item",
      identifier: key,
      url: itemUrl(config, key),
      summary: clip(`${key} ${item.title}`, 500),
      text: text.slice(0, 4000),
      meta: [
        ["State", dash(item.state.name)],
        ["Priority", item.priority],
        ["Assignees", dash(people(item))],
        ["Labels", dash(tags(item))],
        ["Target date", dash(item.targetDate)],
        ["Updated", dash(item.updatedAt)],
        ["Link", itemUrl(config, key)],
      ].map(([k, v]) => ({ key: k ?? "", value: clip(v ?? "", 300) })),
      columns: ["Author", "When", "Comment"],
      rows: shown.map((c) => [clip(c.author, 100), c.createdAt.slice(0, 16), clip(c.body, 1000)]),
      truncated: found.truncated,
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
    detail: { identifier: key, item, comments: shown },
  };
}

export async function readTool(
  tool: string,
  args: Args,
  api: Plane,
  config: Configuration,
): Promise<ToolResult> {
  switch (tool) {
    case "plane.project.list": {
      const all = (await api.projects()).slice(0, integer(args, "limit", 20));
      return table(
        "plane.projects",
        `${plural(all.length, "project")} in ${api.workspace}`,
        ["Identifier", "Name", "Description"],
        all.map((p) => [p.identifier, p.name, dash(p.description)]),
        false,
      );
    }
    case "plane.state.list": {
      const project = await projectOf(api, config, args);
      const states = await api.states(project.id);
      return table(
        "plane.states",
        `${plural(states.length, "state")} in ${project.identifier}`,
        ["State", "Group", "Order", "Colour"],
        states.map((s) => [s.name, s.group, String(s.sequence), dash(s.color)]),
        false,
      );
    }
    case "plane.cycle.list": {
      const project = await projectOf(api, config, args);
      const cycles = await api.cycles(project.id, str(args, "view"));
      return table(
        "plane.cycles",
        `${plural(cycles.items.length, "cycle")} in ${project.identifier}`,
        ["Cycle", "Status", "Start", "End"],
        cycles.items.map((c) => [c.name, dash(c.status), dash(c.start), dash(c.end)]),
        cycles.truncated || cycles.next !== undefined,
      );
    }
    case "plane.module.list": {
      const project = await projectOf(api, config, args);
      const modules = await api.modules(project.id);
      return table(
        "plane.modules",
        `${plural(modules.items.length, "module")} in ${project.identifier}`,
        ["Module", "Status", "Start", "Target"],
        modules.items.map((m) => [m.name, dash(m.status), dash(m.start), dash(m.end)]),
        modules.truncated || modules.next !== undefined,
      );
    }
    case "plane.item.list":
      return listItems(api, config, args);
    case "plane.item.search": {
      const query = str(args, "query") ?? "";
      const ref = str(args, "project") || config.project;
      const project = ref ? await api.resolveProject(ref) : undefined;
      const found = await api.search(query, project?.id, integer(args, "limit", config.limit));
      return table(
        "plane.items",
        `${plural(found.items.length, "match")} for “${query}”`,
        ["Item", "Title"],
        found.items.map((entry) => [entry.identifier, entry.title]),
        found.truncated,
      );
    }
    case "plane.item.view":
      return viewItem(api, config, args);
    default:
      throw new PlaneError(`Unknown tool ${tool}`);
  }
}

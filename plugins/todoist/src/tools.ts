import { TodoistError, type Todoist } from "./api.ts";
import { ID, type Configuration } from "./config.ts";
import { clip, cut, due, flag, stamp, type Source } from "./models.ts";
import { findLabel, loadLabels, loadProjects, loadTask, loadTasks } from "./read.ts";
import type { LabelList, Opened, ProjectList, TaskList, TaskView } from "./session.ts";
import { str, type Args } from "./writes.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call read, so the panel can show it. */
  readonly opened: Opened;
}
/** The most characters of description and comments one tool result holds. */
const TEXT_CHARS = 12_000;
export const KINDS = [
  "today",
  "upcoming",
  "projects",
  "labels",
  "project_tasks",
  "label_tasks",
  "task",
] as const;
const MAX_LIMIT = 25;

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const dash = (value: string) => value || "–";

/** `limit` rows from `from`, and what the call says about the rest. */
function window<T>(rows: readonly T[], from: number, limit: number, truncated: boolean) {
  const next = from + limit < rows.length ? String(from + limit) : "";
  return {
    rows: rows.slice(from, from + limit),
    next_offset: next,
    notes: [
      ...(next === "" ? [] : ["More exist; call again with offset set to next_offset."]),
      ...(truncated ? ["The host cut the response at its size cap; some rows are missing."] : []),
    ],
  };
}
const label = (source: Source, mine: string) =>
  source.kind === "project"
    ? source.project.name
    : source.kind === "label"
      ? `@${source.label.name}`
      : mine;

function tasksOutput(
  view: TaskList,
  from: number,
  limit: number,
  days: number,
  now: number,
): { [key: string]: Json } {
  const page = window(view.tasks, from, limit, view.truncated);
  const what = label(
    view.source,
    view.source.kind === "today" ? "today and overdue" : `next ${days} days`,
  );
  return {
    type: "todoist.tasks",
    summary: clip(`${plural(view.tasks.length, "task")} (${what})`, 500),
    meta: [],
    columns: ["Id", "Task", "Due", "Priority", "Project", "Labels"],
    rows: page.rows.map((one) =>
      [
        one.id,
        one.content,
        due(one, now)?.label ?? "",
        flag(one.priority),
        view.source.kind === "project"
          ? view.source.project.name
          : (view.names[one.projectId] ?? ""),
        one.labels.map((tag) => `@${tag}`).join(" "),
      ].map((cell, at) => clip(at === 0 ? cell : dash(cell), 400)),
    ),
    text: "",
    truncated: view.truncated,
    next_offset: page.next_offset,
    notes: page.notes,
  };
}

function projectsOutput(view: ProjectList, from: number, limit: number): { [key: string]: Json } {
  const page = window(view.projects, from, limit, view.truncated);
  return {
    type: "todoist.projects",
    summary: clip(plural(view.projects.length, "project"), 500),
    meta: [],
    columns: ["Id", "Name", "Colour", "Favourite"],
    rows: page.rows.map((one) =>
      [one.id, one.name, dash(one.color), one.favorite ? "yes" : "no"].map((cell) =>
        clip(cell, 400),
      ),
    ),
    text: "",
    truncated: view.truncated,
    next_offset: page.next_offset,
    notes: page.notes,
  };
}

function labelsOutput(view: LabelList, from: number, limit: number): { [key: string]: Json } {
  const page = window(view.labels, from, limit, view.truncated);
  return {
    type: "todoist.labels",
    summary: clip(plural(view.labels.length, "label"), 500),
    meta: [],
    columns: ["Id", "Name", "Colour"],
    rows: page.rows.map((one) =>
      [one.id, one.name, dash(one.color)].map((cell) => clip(cell, 400)),
    ),
    text: "",
    truncated: view.truncated,
    next_offset: page.next_offset,
    notes: page.notes,
  };
}

function taskOutput(view: TaskView, now: number): { [key: string]: Json } {
  const { task: found } = view;
  const when = due(found, now);
  const meta: [string, string][] = [
    ["Status", found.done ? "complete" : "active"],
    [
      "Due",
      found.dueDate
        ? `${found.dueDate}${found.dueTime ? ` ${found.dueTime}` : ""} (${when?.label ?? ""})`
        : "",
    ],
    ["Due string", found.dueString],
    ["Priority", flag(found.priority)],
    ["Project", view.project],
    ["Labels", found.labels.map((tag) => `@${tag}`).join(" ")],
    ["Created", stamp(found.created)],
    ["Link", found.url],
  ];
  const body = [
    ...(found.description ? ["Description:", found.description] : []),
    ...(view.comments.length > 0
      ? ["", "Comments:", ...view.comments.map((one) => `— ${stamp(one.when)}: ${one.body}`)]
      : []),
  ];
  const notes: string[] = [];
  if (view.moreComments) notes.push("There are earlier comments than shown.");
  if (view.truncated)
    notes.push("The host cut a response at its size cap; some fields may be missing.");
  return {
    type: "todoist.task",
    summary: clip(`${found.content} (${flag(found.priority)})`, 500),
    meta: meta
      .filter(([, value]) => value !== "")
      .map(([key, value]) => ({ key, value: clip(value, 400) })),
    columns: [],
    rows: [],
    text: cut(body.join("\n"), TEXT_CHARS),
    truncated: view.truncated,
    next_offset: "",
    notes: notes.map((note) => clip(note, 300)),
  };
}

function whole(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new TodoistError(`${key} must be a positive whole number`);
  return value as number;
}

/** todoist_read: Today, Upcoming, the projects, the labels, a project's or a label's tasks, or one task. */
export async function readTool(
  args: Args,
  api: Todoist,
  config: Configuration,
  now: number,
): Promise<ToolResult> {
  const kind = str(args, "kind");
  if (!(KINDS as readonly string[]).includes(kind ?? ""))
    throw new TodoistError(`kind is one of ${KINDS.join(", ")}`);
  const limit = whole(args, "limit") ?? config.limit;
  if (limit > MAX_LIMIT) throw new TodoistError(`limit is at most ${MAX_LIMIT}`);
  const offsetText = str(args, "offset") ?? "0";
  if (!/^\d{1,6}$/u.test(offsetText))
    throw new TodoistError("offset is the next_offset of the previous page.");
  const from = Number(offsetText);
  const id = (str(args, "id") ?? "").trim();
  const days = config.upcomingDays;
  if (kind === "today" || kind === "upcoming") {
    const opened = await loadTasks(api, { kind }, from);
    return { output: tasksOutput(opened, from, limit, days, now), opened };
  }
  if (kind === "projects") {
    const opened = await loadProjects(api, from);
    return { output: projectsOutput(opened, from, limit), opened };
  }
  if (kind === "labels") {
    const opened = await loadLabels(api, from);
    return { output: labelsOutput(opened, from, limit), opened };
  }
  if (kind === "label_tasks") {
    const name = (str(args, "label") ?? "").trim();
    if (name === "") throw new TodoistError("label is required: a label name (see kind labels).");
    const opened = await loadTasks(api, { kind: "label", label: await findLabel(api, name) }, from);
    return { output: tasksOutput(opened, from, limit, days, now), opened };
  }
  if (!ID.test(id))
    throw new TodoistError("id is required: a task or project id (the Id column of a list).");
  if (kind === "task") {
    const opened = await loadTask(api, config, id);
    return { output: taskOutput(opened, now), opened };
  }
  const opened = await loadTasks(api, { kind: "project", project: await api.project(id) }, from);
  return { output: tasksOutput(opened, from, limit, days, now), opened };
}

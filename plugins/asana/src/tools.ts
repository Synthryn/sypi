import { AsanaError, type Asana } from "./api.ts";
import { GID, type Configuration } from "./config.ts";
import { clip, cut, due, stamp, type Task } from "./models.ts";
import { loadProject, loadProjects, loadTask, loadTasks } from "./read.ts";
import type { Opened, ProjectList, TaskList, TaskView } from "./session.ts";
import { str, type Args } from "./writes.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call read, so the panel can show it. */
  readonly opened: Opened;
}
/** The most characters of subtasks and comments one tool result holds. */
const TEXT_CHARS = 12_000;
export const KINDS = ["tasks", "projects", "project_tasks", "task"] as const;

function integer(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new AsanaError(`${key} must be a positive whole number`);
  return value as number;
}
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const dash = (value: string) => value || "–";
const when = (found: Task, now: number) => due(found.dueOn, found.done, now)?.label ?? "–";

function tail(view: { next: string; truncated: boolean }): {
  next_offset: string;
  notes: string[];
} {
  return {
    next_offset: view.next,
    notes: [
      ...(view.next === "" ? [] : ["More exist; call again with offset set to next_offset."]),
      ...(view.truncated
        ? ["The host cut the response at its size cap; some rows are missing."]
        : []),
    ],
  };
}

function tasksOutput(view: TaskList, now: number): { [key: string]: Json } {
  return {
    type: "asana.tasks",
    summary: clip(
      `${plural(view.tasks.length, "task")} (${view.project?.name ?? "assigned to me"}, incomplete)`,
      500,
    ),
    meta: [],
    columns: ["Id", "Name", "Due", "Done", "Project", "Assignee"],
    rows: view.tasks
      .slice(0, 50)
      .map((one) =>
        [
          one.gid,
          one.name,
          when(one, now),
          one.done ? "yes" : "no",
          one.projects.join(", "),
          one.assignee,
        ].map((cell, at) => clip(at === 0 ? cell : dash(cell), 400)),
      ),
    text: "",
    truncated: view.truncated,
    ...tail(view),
  };
}

function projectsOutput(view: ProjectList): { [key: string]: Json } {
  return {
    type: "asana.projects",
    summary: clip(`${plural(view.projects.length, "project")}`, 500),
    meta: [],
    columns: ["Id", "Name", "Owner", "Colour"],
    rows: view.projects
      .slice(0, 50)
      .map((one) =>
        [one.gid, one.name, dash(one.owner), dash(one.color)].map((cell) => clip(cell, 400)),
      ),
    text: "",
    truncated: view.truncated,
    ...tail(view),
  };
}

function taskOutput(view: TaskView, now: number): { [key: string]: Json } {
  const { task: found } = view;
  const meta: [string, string][] = [
    ["Status", found.done ? "complete" : "incomplete"],
    ["Due", found.dueOn ? `${found.dueOn} (${when(found, now)})` : ""],
    ["Assignee", found.assignee],
    ["Projects", found.projects.join(", ")],
    ["Parent", found.parent],
    ["Created", stamp(found.created)],
    ["Link", found.url],
  ];
  const body = [
    ...(found.notes ? ["Notes:", found.notes] : []),
    ...(view.subtasks.length > 0
      ? [
          "",
          "Subtasks:",
          ...view.subtasks.map((one) => `— [${one.done ? "x" : " "}] ${one.name} (${one.gid})`),
        ]
      : []),
    ...(view.comments.length > 0
      ? [
          "",
          "Comments:",
          ...view.comments.map((one) => `— ${one.author} ${stamp(one.when)}: ${one.body}`),
        ]
      : []),
  ];
  const notes: string[] = [];
  if (view.moreSubtasks) notes.push("There are more subtasks than shown.");
  if (view.moreComments) notes.push("There are earlier comments than shown.");
  if (view.truncated)
    notes.push("The host cut a response at its size cap; some fields may be missing.");
  return {
    type: "asana.task",
    summary: clip(`${found.name} (${found.done ? "complete" : "incomplete"})`, 500),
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

/** asana_read: my tasks, the projects, one project's tasks, or one task. `offset` pages a list. */
export async function readTool(
  args: Args,
  api: Asana,
  config: Configuration,
  now: number,
): Promise<ToolResult> {
  const kind = str(args, "kind");
  if (!(KINDS as readonly string[]).includes(kind ?? ""))
    throw new AsanaError(`kind is one of ${KINDS.join(", ")}`);
  const limit = integer(args, "limit") ?? config.limit;
  if (limit > 25) throw new AsanaError("limit is at most 25");
  const offset = str(args, "offset") ?? "";
  const id = (str(args, "id") ?? "").trim();
  if (kind === "tasks") {
    const opened = await loadTasks(api, undefined, limit, offset);
    return { output: tasksOutput(opened, now), opened };
  }
  if (kind === "projects") {
    const opened = await loadProjects(api, limit, offset);
    return { output: projectsOutput(opened), opened };
  }
  if (!GID.test(id)) throw new AsanaError("id is required: a task or project id (digits only).");
  if (kind === "task") {
    const opened = await loadTask(api, config, id);
    return { output: taskOutput(opened, now), opened };
  }
  const opened =
    offset === ""
      ? await loadProject(api, id, limit)
      : await loadTasks(api, await api.projectNamed(id), limit, offset);
  return { output: tasksOutput(opened, now), opened };
}

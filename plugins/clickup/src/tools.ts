import { ClickUpError, type ClickUp } from "./api.ts";
import { NUM, TASK_ID, type Configuration } from "./config.ts";
import { clip, cut, stamp, type Task } from "./models.ts";
import { loadLists, loadSpaces, loadTask, loadTasks, loadTeams } from "./read.ts";
import type { Opened, TaskList, TaskView } from "./session.ts";
import { str, type Args } from "./writes.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call read, so the panel can show it. */
  readonly opened: Opened;
}
/** The most characters of subtasks, checklists and comments one tool result holds. */
const TEXT_CHARS = 12_000;
export const KINDS = ["teams", "spaces", "lists", "my_tasks", "tasks", "task"] as const;

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const dash = (value: string) => value || "–";
const table = (
  type: string,
  summary: string,
  columns: string[],
  rows: string[][],
  more: { page: number; hasMore: boolean; truncated: boolean },
): { [key: string]: Json } => ({
  type,
  summary: clip(summary, 500),
  meta: [],
  columns,
  rows: rows
    .slice(0, 50)
    .map((one) => one.map((cell, at) => clip(at === 0 ? cell : dash(cell), 400))),
  text: "",
  truncated: more.truncated,
  page: more.page,
  has_more: more.hasMore,
  notes: [
    ...(more.hasMore ? ["More exist; call again with page set to page + 1."] : []),
    ...(more.truncated
      ? ["The host cut the response at its size cap; some rows are missing."]
      : []),
  ],
});
const flat = { page: 0, hasMore: false, truncated: false };

function tasksOutput(view: TaskList): { [key: string]: Json } {
  return table(
    "clickup.tasks",
    `${plural(view.tasks.length, "task")} (${view.list?.name ?? "assigned to me"}, open, page ${view.page})`,
    ["Id", "Name", "Status", "Priority", "Due", "Assignees", "List"],
    view.tasks.map((one: Task) => [
      one.id,
      one.name,
      one.status.name,
      one.priority,
      one.due ? `${one.dueDay} (${one.due.label})` : "",
      one.assignees.join(", "),
      one.listName,
    ]),
    { page: view.page, hasMore: !view.last, truncated: view.truncated },
  );
}

function taskOutput(view: TaskView): { [key: string]: Json } {
  const { task: found } = view;
  const meta: [string, string][] = [
    ["Status", found.status.name],
    ["Statuses", view.statuses.map((one) => one.name).join(", ")],
    ["Priority", found.priority],
    ["Due", found.due ? `${found.dueDay} (${found.due.label})` : ""],
    ["Assignees", found.assignees.join(", ")],
    ["List", found.listName ? `${found.listName} (${found.listId})` : ""],
    ["Parent", found.parent],
    ["Created", stamp(found.created)],
    ["Link", found.url],
  ];
  const body = [
    ...(found.description ? ["Description:", found.description] : []),
    ...(found.subtasks.length > 0
      ? [
          "",
          "Subtasks:",
          ...found.subtasks.map((one) => `— [${one.status.name}] ${one.name} (${one.id})`),
        ]
      : []),
    ...found.checklists.flatMap((one) => [
      "",
      `Checklist ${one.name}:`,
      ...one.items.map((item) => `— [${item.done ? "x" : " "}] ${item.name}`),
    ]),
    ...(view.comments.length > 0
      ? [
          "",
          "Comments:",
          ...view.comments.map((one) => `— ${one.author} ${stamp(one.when)}: ${one.body}`),
        ]
      : []),
  ];
  const notes: string[] = [];
  if (view.moreComments) notes.push("There are earlier comments than shown.");
  if (view.truncated)
    notes.push("The host cut a response at its size cap; some fields may be missing.");
  return {
    type: "clickup.task",
    summary: clip(`${found.name} (${found.status.name})`, 500),
    meta: meta
      .filter(([, value]) => value !== "")
      .map(([key, value]) => ({ key, value: clip(value, 400) })),
    columns: [],
    rows: [],
    text: cut(body.join("\n"), TEXT_CHARS),
    truncated: view.truncated,
    page: 0,
    has_more: false,
    notes: notes.map((note) => clip(note, 300)),
  };
}

/** clickup_read: workspaces, spaces, lists, my tasks, a list's tasks or one task. `page` pages the task lists. */
export async function readTool(
  args: Args,
  api: ClickUp,
  config: Configuration,
): Promise<ToolResult> {
  const kind = str(args, "kind");
  if (!(KINDS as readonly string[]).includes(kind ?? ""))
    throw new ClickUpError(`kind is one of ${KINDS.join(", ")}`);
  const page = args["page"] === undefined ? 0 : (args["page"] as number);
  if (!Number.isSafeInteger(page) || page < 0)
    throw new ClickUpError("page is a whole number from 0");
  const id = (str(args, "id") ?? "").trim();
  const need = (pattern: RegExp, what: string) => {
    if (!pattern.test(id)) throw new ClickUpError(`id is required: a ${what} id.`);
  };
  if (kind === "teams") {
    const opened = await loadTeams(api);
    return {
      output: table(
        "clickup.teams",
        plural(opened.teams.length, "workspace"),
        ["Id", "Name"],
        opened.teams.map((one) => [one.id, one.name]),
        flat,
      ),
      opened,
    };
  }
  if (kind === "my_tasks") {
    const opened = await loadTasks(api, undefined, page);
    return { output: tasksOutput(opened), opened };
  }
  if (kind === "spaces") {
    const team = id === "" ? await api.team() : { id, name: "" };
    if (id !== "") need(NUM, "workspace");
    const opened = await loadSpaces(api, team);
    return {
      output: table(
        "clickup.spaces",
        plural(opened.spaces.length, "space"),
        ["Id", "Name"],
        opened.spaces.map((one) => [one.id, one.name]),
        flat,
      ),
      opened,
    };
  }
  if (kind === "lists") {
    need(NUM, "space");
    const opened = await loadLists(api, await api.team(), { id, name: "" });
    return {
      output: table(
        "clickup.lists",
        plural(opened.lists.length, "list"),
        ["Id", "Name", "Folder", "Tasks"],
        opened.lists.map((one) => [
          one.id,
          one.name,
          one.folder,
          one.count >= 0 ? String(one.count) : "",
        ]),
        flat,
      ),
      opened,
    };
  }
  if (kind === "tasks") {
    need(NUM, "list");
    const opened = await loadTasks(api, (await api.listNamed(id)).found, page);
    return { output: tasksOutput(opened), opened };
  }
  need(TASK_ID, "task");
  const opened = await loadTask(api, config, id);
  return { output: taskOutput(opened), opened };
}

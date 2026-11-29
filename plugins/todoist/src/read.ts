import { TodoistError, type Todoist } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Label, Project, Source, Task } from "./models.ts";
import type { Listing, LabelList, ProjectList, TaskList, TaskView } from "./session.ts";

const dueKey = (one: Task) =>
  one.dueDate === "" ? "9" : `0${one.dueDate}${one.dueTime || "00:00"}`;
/** Due soonest first (no date last), then the more urgent; a project keeps Todoist's own order. */
function sorted(source: Source, tasks: Task[]): Task[] {
  if (source.kind === "project") return tasks;
  return tasks.toSorted((a, b) => dueKey(a).localeCompare(dueKey(b)) || b.priority - a.priority);
}

/** The active tasks of `source`, with the project names their rows show. */
export async function loadTasks(api: Todoist, source: Source, from = 0): Promise<TaskList> {
  const [found, projects] = await Promise.all([
    api.tasks(source),
    // The names are a convenience: a failure shows rows without them, the tasks request reports real errors.
    source.kind === "project" ? undefined : api.projects().catch(() => undefined),
  ]);
  return {
    kind: "tasks",
    source,
    tasks: sorted(source, found.items),
    names: Object.fromEntries((projects?.items ?? []).map((one) => [one.id, one.name])),
    from,
    truncated: found.truncated,
  };
}

export async function loadProjects(api: Todoist, from = 0): Promise<ProjectList> {
  const found = await api.projects();
  return { kind: "projects", projects: found.items, from, truncated: found.truncated };
}
export async function loadLabels(api: Todoist, from = 0): Promise<LabelList> {
  const found = await api.labels();
  return { kind: "labels", labels: found.items, from, truncated: found.truncated };
}

/** A project by id or name (any case). */
export async function findProject(api: Todoist, ref: string): Promise<Project> {
  const want = ref.trim().toLowerCase();
  const { items } = await api.projects();
  const found = items.find((one) => one.id === ref.trim() || one.name.toLowerCase() === want);
  if (!found) throw new TodoistError(`No project “${ref}”; /todoist projects lists them.`);
  return found;
}
/** A label by name (any case, a leading @ allowed). */
export async function findLabel(api: Todoist, ref: string): Promise<Label> {
  const want = ref.trim().replace(/^@/u, "").toLowerCase();
  const { items } = await api.labels();
  const found = items.find((one) => one.name.toLowerCase() === want);
  if (!found) throw new TodoistError(`No label “${ref}”; /todoist labels lists them.`);
  return found;
}

/** `view` at the page before or after, without asking Todoist again. */
export function turn(view: Listing, rows: number, forward: boolean): Listing {
  const total =
    view.kind === "tasks"
      ? view.tasks.length
      : view.kind === "projects"
        ? view.projects.length
        : view.labels.length;
  const from = forward
    ? Math.min(view.from + rows, Math.max(0, total - 1))
    : Math.max(0, view.from - rows);
  return { ...view, from };
}

/** One task with its project and latest comments. */
export async function loadTask(api: Todoist, config: Configuration, id: string): Promise<TaskView> {
  const shown = await api.task(id);
  const [project, comments] = await Promise.all([
    shown.found.projectId === ""
      ? undefined
      : api.project(shown.found.projectId).catch(() => undefined),
    config.comments > 0 && shown.found.comments > 0
      ? api.comments(id, config.comments)
      : { items: [], more: false, truncated: false },
  ]);
  return {
    kind: "task",
    task: shown.found,
    project: project?.name ?? "",
    comments: comments.items,
    moreComments: comments.more,
    truncated: shown.truncated || comments.truncated,
  };
}

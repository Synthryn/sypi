import type { Asana } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Project } from "./models.ts";
import type { Listing, ProjectList, TaskList, TaskView } from "./session.ts";

const none = { items: [], next: "", truncated: false };

/** My incomplete tasks, or `project`'s; `trail` are the offsets of the pages before this one. */
export async function loadTasks(
  api: Asana,
  project: Project | undefined,
  limit: number,
  offset = "",
  trail: readonly string[] = [],
): Promise<TaskList> {
  const found = project
    ? await api.projectTasks(project.gid, limit, offset)
    : await api.myTasks(limit, offset);
  return {
    kind: "tasks",
    project,
    tasks: found.items,
    offset,
    trail,
    next: found.next,
    truncated: found.truncated,
  };
}

export async function loadProjects(
  api: Asana,
  limit: number,
  offset = "",
  trail: readonly string[] = [],
): Promise<ProjectList> {
  const found = await api.projects(limit, offset);
  return {
    kind: "projects",
    projects: found.items,
    offset,
    trail,
    next: found.next,
    truncated: found.truncated,
  };
}

/** The first page of one project's tasks, by gid. */
export async function loadProject(api: Asana, gid: string, limit: number): Promise<TaskList> {
  return loadTasks(api, await api.projectNamed(gid), limit);
}

/** The page before or after `view`. */
export function turn(api: Asana, view: Listing, limit: number, forward: boolean): Promise<Listing> {
  const trail = forward ? [...view.trail, view.offset] : view.trail.slice(0, -1);
  const offset = forward ? view.next : (view.trail.at(-1) ?? "");
  return view.kind === "projects"
    ? loadProjects(api, limit, offset, trail)
    : loadTasks(api, view.project, limit, offset, trail);
}

/** One task with its subtasks and latest comments. */
export async function loadTask(api: Asana, config: Configuration, gid: string): Promise<TaskView> {
  const [shown, subtasks, comments] = await Promise.all([
    api.task(gid),
    config.subtasks > 0 ? api.subtasks(gid, config.subtasks) : none,
    config.comments > 0
      ? api.comments(gid, config.comments)
      : { items: [], more: false, truncated: false },
  ]);
  return {
    kind: "task",
    task: shown.found,
    subtasks: subtasks.items,
    moreSubtasks: subtasks.next !== "",
    comments: comments.items,
    moreComments: comments.more,
    truncated: shown.truncated || subtasks.truncated || comments.truncated,
  };
}

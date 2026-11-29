import type { ClickUp } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { ListRef, Space, Team } from "./models.ts";
import type { ListList, Opened, SpaceList, TaskList, TaskView, TeamList } from "./session.ts";

/** My open tasks, or `list`'s; `page` is ClickUp's page number. */
export async function loadTasks(
  api: ClickUp,
  list: ListRef | undefined,
  page = 0,
): Promise<TaskList> {
  const found = list ? await api.listTasks(list.id, page) : await api.myTasks(page);
  return {
    kind: "tasks",
    list,
    tasks: found.items,
    page: found.page,
    last: found.last,
    truncated: found.truncated,
  };
}
export async function loadTeams(api: ClickUp): Promise<TeamList> {
  return { kind: "teams", teams: await api.teams() };
}
export async function loadSpaces(api: ClickUp, team: Team): Promise<SpaceList> {
  return { kind: "spaces", team, spaces: await api.spaces(team.id) };
}
export async function loadLists(api: ClickUp, team: Team, space: Space): Promise<ListList> {
  return { kind: "lists", team, space, lists: await api.lists(space.id) };
}
/** The Workspaces tab: the account's only workspace opens straight to its spaces. */
export async function loadBrowse(api: ClickUp): Promise<TeamList | SpaceList> {
  const teams = await loadTeams(api);
  const [only] = teams.teams;
  return teams.teams.length === 1 && only ? loadSpaces(api, only) : teams;
}
/** The first page of one list's tasks, by id. */
export async function loadList(api: ClickUp, id: string): Promise<TaskList> {
  return loadTasks(api, (await api.listNamed(id)).found);
}

/** One task with its list's statuses and latest comments. */
export async function loadTask(api: ClickUp, config: Configuration, id: string): Promise<TaskView> {
  const shown = await api.task(id);
  const [workflow, comments] = await Promise.all([
    shown.found.listId === "" ? undefined : api.listNamed(shown.found.listId),
    config.comments > 0
      ? api.comments(id, config.comments)
      : { items: [], more: false, truncated: false },
  ]);
  return {
    kind: "task",
    task: shown.found,
    statuses: workflow?.statuses ?? [],
    comments: comments.items,
    moreComments: comments.more,
    truncated: shown.truncated || comments.truncated,
  };
}

/** `shown`, read again (the page it is on, for tasks); my first page when nothing is shown. */
export function reload(
  api: ClickUp,
  config: Configuration,
  shown: Opened | undefined,
): Promise<Opened> {
  if (shown?.kind === "task") return loadTask(api, config, shown.task.id);
  if (shown?.kind === "teams") return loadTeams(api);
  if (shown?.kind === "spaces") return loadSpaces(api, shown.team);
  if (shown?.kind === "lists") return loadLists(api, shown.team, shown.space);
  return loadTasks(api, shown?.list, shown?.page);
}

import { TodoistError, type Todoist } from "./api.ts";
import type { Configuration } from "./config.ts";
import { navigate, reload } from "./actions.ts";
import type { words } from "./command.ts";
import { findLabel, findProject, loadLabels, loadProjects, loadTask, loadTasks } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { describeComment, describeCreate, describeUpdate, type Staged } from "./writes.ts";

/** What a command's words ask to show. */
export async function opening(
  session: Session,
  api: Todoist,
  config: Configuration,
  { show, id, project, label, number }: ReturnType<typeof words>,
): Promise<Opened> {
  if (number > 0) {
    // The row numbers count from the top of the page shown, even when a task is open over it.
    const shown = session.opened?.kind === "task" ? undefined : (session.opened ?? session.list);
    const found =
      shown &&
      (await navigate(
        { ...session, opened: shown },
        api,
        config,
        `open:${shown.from + number - 1}`,
        config.baseUrl,
      ).catch(() => undefined));
    if (!found || typeof found === "string" || "run" in found)
      throw new TodoistError(
        `#${number} is not in the list shown; list the tasks first, or use its id.`,
      );
    return found;
  }
  if (id !== "") return loadTask(api, config, id);
  if (project !== "")
    return loadTasks(api, { kind: "project", project: await findProject(api, project) });
  if (label !== "") return loadTasks(api, { kind: "label", label: await findLabel(api, label) });
  if (show === "projects") return loadProjects(api);
  if (show === "labels") return loadLabels(api);
  if (show === "today" || show === "upcoming") return loadTasks(api, { kind: show });
  return reload(api, config, session.list);
}

/**
 * What a field of the panel stages: a new task (in the project or with the label of the list; due today on Today,
 * else the due string kept by the Due field), a comment, or an edit of the open task. The Due field only keeps its
 * text for the next new task (undefined: no card).
 */
export async function submitted(
  session: Session,
  api: Todoist,
  config: Configuration,
  field: string,
  body: string,
): Promise<Staged | undefined> {
  const shown = session.opened;
  if (field === "quick-due") {
    if (shown?.kind !== "tasks") throw new TodoistError("Open a task list first.");
    session.quickDue = body.trim();
    session.notice =
      session.quickDue === ""
        ? "The next new task gets no due date."
        : `The next new task is due ${session.quickDue}.`;
    return undefined;
  }
  if (field === "compose" && shown?.kind === "tasks") {
    session.compose = body;
    const due = session.quickDue || (shown.source.kind === "today" ? "today" : "");
    return describeCreate(
      api,
      {
        content: body,
        ...(due === "" ? {} : { due_string: due }),
        ...(shown.source.kind === "project" ? { project_id: shown.source.project.id } : {}),
        ...(shown.source.kind === "label" ? { labels: [shown.source.label.name] } : {}),
      },
      config.baseUrl,
    );
  }
  if (shown?.kind !== "task") throw new TodoistError("Open a task or a task list first.");
  if (field === "compose") {
    session.compose = body;
    return describeComment(api, shown.task.id, body, config.baseUrl);
  }
  return describeUpdate(
    api,
    field === "edit-content" ? { content: body } : { due_string: body },
    shown.task.id,
    config.baseUrl,
  );
}

import { AsanaError, type Asana } from "./api.ts";
import type { Configuration } from "./config.ts";
import { IDLE } from "./panel.ts";
import { loadProject, loadProjects, loadTask, loadTasks, turn } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { describeDone, type Staged } from "./writes.ts";

/** `shown`, read again (the page it is on, for a list); my first page of tasks when nothing is shown. */
export function reload(
  api: Asana,
  config: Configuration,
  shown: Opened | undefined,
): Promise<Opened> {
  if (shown?.kind === "task") return loadTask(api, config, shown.task.gid);
  if (shown?.kind === "projects")
    return loadProjects(api, config.panelRows, shown.offset, shown.trail);
  return loadTasks(api, shown?.project, config.panelRows, shown?.offset, shown?.trail);
}

/**
 * A press that moves around the panel: the view to show next, a change to put on an approval card, or a
 * notice to show. Approve and Discard are the consumer's.
 */
export async function navigate(
  session: Session,
  api: Asana,
  config: Configuration,
  nodeId: string,
  base: string,
): Promise<Opened | Staged | string> {
  const [kind = "", rest = ""] = nodeId.split(":");
  const { opened } = session;
  const rows = config.panelRows;
  if (nodeId === "refresh") {
    if (opened === undefined && session.list === undefined) throw new AsanaError(IDLE);
    return reload(api, config, opened ?? session.list);
  }
  if (nodeId === "tab:tasks") return loadTasks(api, undefined, rows);
  if (nodeId === "tab:projects") return loadProjects(api, rows);
  if (nodeId === "back") {
    const there = opened?.kind === "task" ? (session.project ?? session.list) : session.list;
    return there ?? loadTasks(api, undefined, rows);
  }
  if (
    (nodeId === "next" || nodeId === "prev") &&
    (opened?.kind === "tasks" || opened?.kind === "projects")
  )
    return turn(api, opened, rows, nodeId === "next");
  if (kind === "open" && opened?.kind === "tasks") {
    const found = opened.tasks[Number(rest)];
    if (!found) throw new AsanaError("That row is no longer shown.");
    return loadTask(api, config, found.gid);
  }
  if (kind === "open" && opened?.kind === "projects") {
    const found = opened.projects[Number(rest)];
    if (!found) throw new AsanaError("That row is no longer shown.");
    return loadProject(api, found.gid, rows);
  }
  if (kind === "sub" && opened?.kind === "task") {
    const found = opened.subtasks[Number(rest)];
    if (!found) throw new AsanaError("That row is no longer shown.");
    return loadTask(api, config, found.gid);
  }
  if ((nodeId === "complete" || nodeId === "reopen") && opened?.kind === "task")
    return describeDone(api, opened.task.gid, nodeId === "complete", base);
  // The client runs these itself; one that reaches the package means that setting is off.
  if (kind === "client")
    return "Your client does not run package buttons that open links: turn on Plugins > Buttons that open links.";
  throw new AsanaError("That action is no longer available.");
}

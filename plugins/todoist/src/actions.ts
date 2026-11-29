import { TodoistError, type Todoist } from "./api.ts";
import type { Configuration } from "./config.ts";
import { loadLabels, loadProjects, loadTask, loadTasks, turn } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { describeDone, describeUpdate, type Staged } from "./writes.ts";

/** `shown`, read again (the page it is on, for a list); Today when nothing is shown. */
export function reload(
  api: Todoist,
  config: Configuration,
  shown: Opened | undefined,
): Promise<Opened> {
  if (shown?.kind === "task") return loadTask(api, config, shown.task.id);
  if (shown?.kind === "projects") return loadProjects(api, shown.from);
  if (shown?.kind === "labels") return loadLabels(api, shown.from);
  return loadTasks(api, shown?.source ?? { kind: "today" }, shown?.from);
}

const gone = () => new TodoistError("That row is no longer shown.");

/**
 * A press that moves around the panel: the view to show next, a change to put on an approval card, or a
 * notice to show. Approve and Discard are the consumer's.
 */
export async function navigate(
  session: Session,
  api: Todoist,
  config: Configuration,
  nodeId: string,
  base: string,
): Promise<Opened | Staged | string> {
  const [kind = "", rest = ""] = nodeId.split(":");
  const { opened } = session;
  if (nodeId === "refresh") return reload(api, config, opened ?? session.list);
  if (nodeId === "tab:today") return loadTasks(api, { kind: "today" });
  if (nodeId === "tab:upcoming") return loadTasks(api, { kind: "upcoming" });
  if (nodeId === "tab:projects") return loadProjects(api);
  if (nodeId === "tab:labels") return loadLabels(api);
  if (nodeId === "back") {
    const there = opened?.kind === "task" ? (session.drill ?? session.list) : session.list;
    return there ?? loadTasks(api, { kind: "today" });
  }
  if ((nodeId === "next" || nodeId === "prev") && opened && opened.kind !== "task")
    return turn(opened, config.panelRows, nodeId === "next");
  if (kind === "open" && opened?.kind === "tasks") {
    const found = opened.tasks[Number(rest)];
    if (!found) throw gone();
    return loadTask(api, config, found.id);
  }
  if (kind === "open" && opened?.kind === "projects") {
    const project = opened.projects[Number(rest)];
    if (!project) throw gone();
    return loadTasks(api, { kind: "project", project });
  }
  if (kind === "open" && opened?.kind === "labels") {
    const label = opened.labels[Number(rest)];
    if (!label) throw gone();
    return loadTasks(api, { kind: "label", label });
  }
  if ((nodeId === "complete" || nodeId === "reopen") && opened?.kind === "task")
    return describeDone(api, opened.task.id, nodeId === "complete", base);
  if (kind === "prio" && opened?.kind === "task" && /^[1-4]$/u.test(rest))
    return describeUpdate(api, { priority: `p${rest}` }, opened.task.id, base);
  if (kind === "undo") {
    const found = session.completed[Number(rest)];
    if (!found) throw gone();
    return describeDone(api, found.id, false, base, found);
  }
  // The client runs these itself; one that reaches the package means that setting is off.
  if (kind === "client")
    return "Your client does not run package buttons that open links: turn on Plugins > Buttons that open links.";
  throw new TodoistError("That action is no longer available.");
}

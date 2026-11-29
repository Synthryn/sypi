import { ClickUpError, type ClickUp } from "./api.ts";
import type { Configuration } from "./config.ts";
import { dayIn } from "./models.ts";
import { IDLE } from "./panel.ts";
import { loadBrowse, loadLists, loadSpaces, loadTask, loadTasks, reload } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { describeDue, describeStatus, type Staged } from "./writes.ts";

const DAY_MS = 86_400_000;
const gone = () => new ClickUpError("That row is no longer shown.");
/** How a view reaches the panel: a drill-down keeps Back, a tab starts over, the rest replace what is shown. */
export const how = (nodeId: string): "push" | "reset" | "replace" =>
  /^(open|sub):/u.test(nodeId) ? "push" : nodeId.startsWith("tab:") ? "reset" : "replace";

/**
 * A press that moves around the panel: the view to show next, a change to put on an approval card, or a
 * notice to show. Approve and Discard are the consumer's.
 */
export async function navigate(
  session: Session,
  api: ClickUp,
  config: Configuration,
  nodeId: string,
  base: string,
  now: number,
): Promise<Opened | Staged | string> {
  const [kind = "", rest = ""] = nodeId.split(":");
  const { opened } = session;
  const at = Number(rest);
  if (nodeId === "refresh") {
    if (opened === undefined) throw new ClickUpError(IDLE);
    return reload(api, config, opened);
  }
  if (nodeId === "tab:mine") return loadTasks(api, undefined);
  if (nodeId === "tab:browse") return loadBrowse(api);
  if (nodeId === "back") return session.trail.pop() ?? loadTasks(api, undefined);
  if ((nodeId === "next" || nodeId === "prev") && opened?.kind === "tasks")
    return loadTasks(api, opened.list, opened.page + (nodeId === "next" ? 1 : -1));
  if (kind === "open" && opened?.kind === "teams") {
    const found = opened.teams[at];
    if (!found) throw gone();
    return loadSpaces(api, found);
  }
  if (kind === "open" && opened?.kind === "spaces") {
    const found = opened.spaces[at];
    if (!found) throw gone();
    return loadLists(api, opened.team, found);
  }
  if (kind === "open" && opened?.kind === "lists") {
    const found = opened.lists[at];
    if (!found) throw gone();
    return loadTasks(api, found);
  }
  if (kind === "open" && opened?.kind === "tasks") {
    const found = opened.tasks[at];
    if (!found) throw gone();
    return loadTask(api, config, found.id);
  }
  if (kind === "sub" && opened?.kind === "task") {
    const found = opened.task.subtasks[at];
    if (!found) throw gone();
    return loadTask(api, config, found.id);
  }
  if (kind === "status" && opened?.kind === "task") {
    const found = opened.statuses[at];
    if (!found) throw gone();
    return describeStatus(api, opened.task.id, found.name, base);
  }
  if (kind === "due" && opened?.kind === "task") {
    if (rest === "none") return describeDue(api, opened.task.id, "none", base);
    const { zone } = await api.me();
    const day = new Date(Date.parse(`${dayIn(now, zone)}T00:00:00Z`) + at * DAY_MS);
    return describeDue(api, opened.task.id, day.toISOString().slice(0, 10), base);
  }
  // The client runs these itself; one that reaches the package means that setting is off.
  if (kind === "client")
    return "Your client does not run package buttons that open links: turn on Plugins > Buttons that open links.";
  throw new ClickUpError("That action is no longer available.");
}

/** The row `#number` of the list on screen, opened; a number that is not a row, or a row that is no view, is refused. */
export async function openRow(
  session: Session,
  api: ClickUp,
  config: Configuration,
  number: number,
  now: number,
): Promise<Opened> {
  const next = await navigate(
    session,
    api,
    config,
    `open:${number - 1}`,
    config.baseUrl,
    now,
  ).catch(() => undefined);
  if (typeof next !== "object" || "run" in next)
    throw new ClickUpError(
      `#${number} is not in the list shown; list the tasks first, or use its id.`,
    );
  return next;
}

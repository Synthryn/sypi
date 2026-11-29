import { GitlabError, type Gitlab } from "./api.ts";
import type { Configuration } from "./config.ts";
import { IDLE } from "./panel.ts";
import { loadItem, loadList, loadPipeline } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { whatOf } from "./tools.ts";
import { describeRetry, type Staged } from "./writes.ts";

/** What the panel shows, read again. */
export async function reload(
  api: Gitlab,
  config: Configuration,
  session: Session,
): Promise<Opened> {
  const { project, opened } = session;
  if (opened?.kind === "item")
    return loadItem(api, config, project, opened.item.kind, opened.item.iid);
  if (opened?.kind === "pipeline") return loadPipeline(api, project, opened.pipeline.id);
  const list = opened ?? session.list;
  return loadList(api, project, list?.what ?? session.what, list?.filter ?? "", config.panelRows);
}

/**
 * A press that moves around the panel: the view to show next, a change to put on an approval card, or a
 * notice to show. Approve and Discard are the consumer's.
 */
export async function navigate(
  session: Session,
  api: Gitlab,
  config: Configuration,
  nodeId: string,
): Promise<Opened | Staged | string> {
  const [kind = "", rest = ""] = nodeId.split(":");
  const { project, opened } = session;
  const rows = config.panelRows;
  if (nodeId === "refresh") {
    if (project === "") throw new GitlabError(IDLE);
    return reload(api, config, session);
  }
  if (kind === "tab" && rest) {
    if (project === "") throw new GitlabError("Name a project first: /gitlab group/name.");
    return loadList(api, project, whatOf(rest), "", rows);
  }
  if (kind === "state" && session.list)
    return loadList(api, project, session.list.what, rest, rows);
  if (nodeId === "back") return session.list ?? loadList(api, project, session.what, "", rows);
  if (kind === "open" && opened?.kind === "list") {
    const at = Number(rest);
    const entry = opened.what === "pipeline" ? opened.pipelines[at] : opened.items[at];
    if (!entry) throw new GitlabError("That row is no longer shown.");
    return "iid" in entry
      ? loadItem(api, config, project, entry.kind, entry.iid)
      : loadPipeline(api, project, entry.id);
  }
  if (kind === "pipeline" && Number(rest) > 0) return loadPipeline(api, project, Number(rest));
  if (kind === "retry" && opened?.kind === "pipeline") {
    const found = opened.jobs[Number(rest)];
    if (!found) throw new GitlabError("That job is no longer shown.");
    return describeRetry(project, opened.pipeline.id, found, config.baseUrl);
  }
  // The client runs these itself; one that reaches the package means that setting is off.
  if (kind === "client")
    return "Your client does not run package buttons that open links: turn on Plugins > Buttons that open links.";
  throw new GitlabError("That action is no longer available.");
}

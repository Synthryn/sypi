import { IncidentsError, type Incidents } from "./api.ts";
import type { Configuration } from "./config.ts";
import { IDLE } from "./panel.ts";
import { loadIncident, loadList, loadOnCall } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { describeStatus, type Staged } from "./writes.ts";

/** What the panel shows, read again. */
export async function reload(
  api: Incidents,
  config: Configuration,
  session: Session,
): Promise<Opened> {
  const { opened } = session;
  if (opened?.kind === "incident") return loadIncident(api, config, opened.incident.id);
  if (opened?.kind === "oncall") return loadOnCall(api, config.panelRows);
  return loadList(api, (opened ?? session.list)?.filter ?? "open", config.panelRows);
}

/**
 * A press that moves around the panel: the view to show next, a change to put on an approval card, or a
 * notice to show. Approve and Discard are the consumer's.
 */
export async function navigate(
  session: Session,
  api: Incidents,
  config: Configuration,
  nodeId: string,
  base: string,
): Promise<Opened | Staged | string> {
  const [kind = "", rest = ""] = nodeId.split(":");
  const { opened } = session;
  const rows = config.panelRows;
  if (nodeId === "refresh") {
    if (opened === undefined && session.list === undefined) throw new IncidentsError(IDLE);
    return reload(api, config, session);
  }
  if (nodeId === "tab:oncall") return loadOnCall(api, rows);
  if (kind === "tab" && (rest === "open" || rest === "triggered" || rest === "resolved"))
    return loadList(api, rest, rows);
  if (nodeId === "back") return session.list ?? loadList(api, "open", rows);
  if (kind === "open" && opened?.kind === "list") {
    const found = opened.incidents[Number(rest)];
    if (!found) throw new IncidentsError("That row is no longer shown.");
    return loadIncident(api, config, found.id);
  }
  if ((nodeId === "acknowledge" || nodeId === "resolve") && opened?.kind === "incident")
    return describeStatus(
      api,
      opened.incident.id,
      nodeId === "resolve" ? "resolved" : "acknowledged",
      base,
    );
  // The client runs these itself; one that reaches the package means that setting is off.
  if (kind === "client")
    return "Your client does not run package buttons that open links: turn on Plugins > Buttons that open links.";
  throw new IncidentsError("That action is no longer available.");
}

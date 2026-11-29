import { AirtableError, type Airtable } from "./api.ts";
import type { Configuration } from "./config.ts";
import { IDLE } from "./panel.ts";
import { fieldsFor, loadBases, loadRecord, loadRecords, loadTables, reload, turn } from "./read.ts";
import type { Opened, Session } from "./session.ts";
import { describeDelete, type Staged } from "./writes.ts";

const missing = () => new AirtableError("That row is no longer shown.");

/** Back's destination when no view was left behind: the level above, read afresh. */
function above(api: Airtable, config: Configuration, shown: Opened | undefined): Promise<Opened> {
  if (shown?.kind === "record")
    return loadRecords(api, shown.base, shown.table, {
      limit: config.panelRows,
      fields: fieldsFor(shown.table, config.columns),
    });
  if (shown?.kind === "records") return loadTables(api, shown.base);
  return loadBases(api);
}

/** What the panel shows after `staged` was sent: the shown view read again, or the level above when its record is gone. */
export async function refreshed(
  session: Session,
  api: Airtable,
  config: Configuration,
  staged: Staged,
): Promise<Opened | undefined> {
  const shown = session.opened;
  if (!shown) return undefined;
  if (shown.kind !== "record" || staged.method !== "DELETE" || shown.record.id !== staged.record)
    return reload(api, shown);
  const before = session.parents.at(-1);
  const there = await (before ? reload(api, before) : above(api, config, shown));
  session.parents.pop();
  return there;
}

/**
 * A press that moves around the panel: the view to show next, a change to put on an approval card, or a
 * notice to show. Going into a row leaves the view behind for Back. Approve and Discard are the consumer's.
 */
export async function navigate(
  session: Session,
  api: Airtable,
  config: Configuration,
  nodeId: string,
  root: string,
): Promise<Opened | Staged | string> {
  const [kind = "", rest = ""] = nodeId.split(":");
  const { opened } = session;
  if (nodeId === "refresh") {
    if (opened === undefined) throw new AirtableError(IDLE);
    return reload(api, opened);
  }
  if (nodeId === "back") {
    const before = session.parents.at(-1);
    const there = await (before ? reload(api, before) : above(api, config, opened));
    session.parents.pop();
    return there;
  }
  if (
    (nodeId === "next" || nodeId === "prev") &&
    (opened?.kind === "bases" || opened?.kind === "records")
  )
    return turn(api, opened, nodeId === "next");
  if (nodeId === "clear" && opened?.kind === "records")
    return loadRecords(api, opened.base, opened.table, {
      limit: opened.limit,
      fields: opened.fields,
    });
  if (kind === "open" && opened) {
    const at = Number(rest);
    let into: Opened;
    if (opened.kind === "bases") {
      const found = opened.bases[at];
      if (!found) throw missing();
      into = await loadTables(api, found);
    } else if (opened.kind === "tables") {
      const found = opened.tables[at];
      if (!found) throw missing();
      into = await loadRecords(api, opened.base, found, {
        limit: config.panelRows,
        fields: fieldsFor(found, config.columns),
      });
    } else if (opened.kind === "records") {
      const found = opened.records[at];
      if (!found) throw missing();
      into = await loadRecord(api, opened.base, opened.table, found.id);
    } else throw missing();
    session.parents.push(opened);
    return into;
  }
  if (nodeId === "delete" && opened?.kind === "record")
    return describeDelete(
      api,
      { base: opened.base.id, table: opened.table.id, known: opened.table },
      opened.record.id,
      root,
    );
  // The client runs these itself; one that reaches the package means that setting is off.
  if (kind === "client")
    return "Your client does not run package buttons that open links: turn on Plugins > Buttons that open links.";
  throw new AirtableError("That action is no longer available.");
}

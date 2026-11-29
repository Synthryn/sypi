import { AirtableError, type Airtable } from "./api.ts";
import type { Words } from "./command.ts";
import type { Configuration } from "./config.ts";
import {
  fieldsFor,
  findTable,
  loadBases,
  loadRecord,
  loadRecords,
  loadTables,
  reload,
} from "./read.ts";
import type { Opened } from "./session.ts";

/** The view the command words name: a row of the shown list, ids, a search in the shown table, or the view on screen. */
export async function openWords(
  shown: Opened | undefined,
  api: Airtable,
  config: Configuration,
  asked: Words,
): Promise<Opened> {
  const rows = config.panelRows;
  if (asked.number > 0) {
    const at = asked.number - 1;
    const miss = () =>
      new AirtableError(
        `#${asked.number} is not in the list shown; list them first, or use its id.`,
      );
    if (shown?.kind === "bases") {
      const found = shown.bases[at];
      return found ? loadTables(api, found) : Promise.reject(miss());
    }
    if (shown?.kind === "tables") {
      const found = shown.tables[at];
      return found
        ? loadRecords(api, shown.base, found, {
            limit: rows,
            fields: fieldsFor(found, config.columns),
          })
        : Promise.reject(miss());
    }
    const found = shown?.kind === "records" ? shown.records[at] : undefined;
    return found && shown?.kind === "records"
      ? loadRecord(api, shown.base, shown.table, found.id)
      : Promise.reject(miss());
  }
  if (asked.base !== "") {
    const base = { id: asked.base, name: "", permission: "" };
    if (asked.table === "") return loadTables(api, base);
    const table = await findTable(api, asked.base, asked.table);
    if (asked.record !== "") return loadRecord(api, base, table, asked.record);
    return loadRecords(api, base, table, {
      limit: rows,
      ...(table.fields.length ? { fields: fieldsFor(table, config.columns) } : {}),
      search: asked.search,
    });
  }
  if (asked.search !== "") {
    if (shown?.kind !== "records")
      throw new AirtableError("Open a table first, or name its base and table ids.");
    return loadRecords(api, shown.base, shown.table, {
      limit: shown.limit,
      fields: shown.fields,
      search: asked.search,
    });
  }
  if (asked.show === "bases" || !shown) return loadBases(api);
  return reload(api, shown);
}

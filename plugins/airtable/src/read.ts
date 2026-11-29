import { AirtableError, type Airtable } from "./api.ts";
import { searchFormula } from "./fields.ts";
import type { Base, Table } from "./models.ts";
import type { BaseList, Opened, RecordList, RecordView, TableList } from "./session.ts";

/** The first `count` field names of a table, the primary first: the columns a list asks for. */
export const fieldsFor = (table: Table, count: number): string[] =>
  table.fields.slice(0, count).map((one) => one.name);

export async function loadBases(
  api: Airtable,
  offset = "",
  trail: readonly string[] = [],
): Promise<BaseList> {
  const found = await api.bases(offset);
  return {
    kind: "bases",
    bases: found.items,
    offset,
    trail,
    next: found.next,
    truncated: found.truncated,
  };
}

export async function loadTables(api: Airtable, base: Base): Promise<TableList> {
  const found = await api.tables(base.id);
  return { kind: "tables", base, tables: found.items, truncated: found.truncated };
}

/** One table by id. When the schema answer was cut and the table is past the cut, its fields are unknown. */
export async function findTable(api: Airtable, baseId: string, id: string): Promise<Table> {
  const { found, cut } = await api.table(baseId, id);
  if (found) return found;
  if (cut) return { id, name: "", primary: "", fields: [] };
  throw new AirtableError(`No table ${id} in ${baseId}, or the token cannot see it.`);
}

export interface RecordOptions {
  readonly limit: number;
  /** The field names to ask for; none asks for all of them. */
  readonly fields?: readonly string[];
  readonly search?: string;
  /** A filterByFormula of the caller's own; not with a search. */
  readonly formula?: string;
  readonly offset?: string;
  readonly trail?: readonly string[];
}

/** A page of a table's records. */
export async function loadRecords(
  api: Airtable,
  base: Base,
  table: Table,
  options: RecordOptions,
): Promise<RecordList> {
  const search = (options.search ?? "").trim();
  if (search !== "" && options.formula)
    throw new AirtableError("Give a search or a formula, not both.");
  const formula =
    search === ""
      ? (options.formula ?? "")
      : searchFormula(
          search,
          table.fields.map((one) => one.name),
        );
  const offset = options.offset ?? "";
  const found = await api.records(base.id, table.id, {
    limit: options.limit,
    ...(options.fields ? { fields: options.fields } : {}),
    formula,
    offset,
  });
  // A table whose fields are unknown has its columns from what came back.
  const fields = options.fields?.length
    ? options.fields
    : [...new Set(found.items.flatMap((one) => Object.keys(one.fields)))].slice(0, 6);
  return {
    kind: "records",
    base,
    table,
    records: found.items,
    fields,
    limit: options.limit,
    search,
    formula,
    offset,
    trail: options.trail ?? [],
    next: found.next,
    truncated: found.truncated,
  };
}

export async function loadRecord(
  api: Airtable,
  base: Base,
  table: Table,
  id: string,
): Promise<RecordView> {
  const { found, truncated } = await api.record(base.id, table.id, id);
  return { kind: "record", base, table, record: found, truncated };
}

/** `view`'s query at another page. A search rebuilds its formula, so only a formula given without one is kept. */
const pageOf = (api: Airtable, view: RecordList, offset: string, trail: readonly string[]) =>
  loadRecords(api, view.base, view.table, {
    limit: view.limit,
    fields: view.fields,
    search: view.search,
    formula: view.search === "" ? view.formula : "",
    offset,
    trail,
  });

/** `shown`, read again (the page it is on, for a list). */
export function reload(api: Airtable, shown: Opened): Promise<Opened> {
  switch (shown.kind) {
    case "bases":
      return loadBases(api, shown.offset, shown.trail);
    case "tables":
      return loadTables(api, shown.base);
    case "records":
      return pageOf(api, shown, shown.offset, shown.trail);
    case "record":
      return loadRecord(api, shown.base, shown.table, shown.record.id);
  }
}

/** The page before or after `view`. */
export function turn(
  api: Airtable,
  view: BaseList | RecordList,
  forward: boolean,
): Promise<BaseList | RecordList> {
  const trail = forward ? [...view.trail, view.offset] : view.trail.slice(0, -1);
  const offset = forward ? view.next : (view.trail.at(-1) ?? "");
  return view.kind === "bases" ? loadBases(api, offset, trail) : pageOf(api, view, offset, trail);
}

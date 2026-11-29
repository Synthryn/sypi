import { AirtableError, idOf, type Airtable } from "./api.ts";
import type { Configuration } from "./config.ts";
import { cell, clip, cut, stamp, type Table } from "./models.ts";
import { fieldsFor, findTable, loadBases, loadRecord, loadRecords, loadTables } from "./read.ts";
import type { BaseList, Opened, RecordList, RecordView, TableList } from "./session.ts";
import { str, type Args } from "./writes.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call read, so the panel can show it. */
  readonly opened: Opened;
}
/** The most characters of one record's fields a tool result holds. */
const TEXT_CHARS = 12_000;
/** The fields a records read asks for when the call names none: enough to recognise a row, small enough for 16 KiB. */
const MODEL_FIELDS = 6;
export const KINDS = ["bases", "tables", "records", "record"] as const;
/** The most field names one call may name; with the id column they fit the 12 columns of the result. */
export const MAX_FIELDS = 10;

function integer(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new AirtableError(`${key} must be a positive whole number`);
  return value as number;
}
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function tail(view: { next?: string; truncated: boolean }): {
  next_offset: string;
  notes: string[];
} {
  const next = view.next ?? "";
  return {
    next_offset: next,
    notes: [
      ...(next === "" ? [] : ["More exist; call again with offset set to next_offset."]),
      ...(view.truncated
        ? ["The host cut the response at its size cap; some rows are missing."]
        : []),
    ],
  };
}
const list = (
  type: string,
  summary: string,
  columns: string[],
  rows: string[][],
  view: { next?: string; truncated: boolean },
): { [key: string]: Json } => ({
  type,
  summary: clip(summary, 500),
  meta: [],
  columns,
  rows: rows.slice(0, 50).map((row) => row.map((one) => clip(one, 400))),
  text: "",
  truncated: view.truncated,
  ...tail(view),
});
const dash = (value: string) => value || "–";

const basesOutput = (view: BaseList) =>
  list(
    "airtable.bases",
    plural(view.bases.length, "base"),
    ["Id", "Name", "Access"],
    view.bases.map((one) => [one.id, one.name, dash(one.permission)]),
    view,
  );
const tablesOutput = (view: TableList) =>
  list(
    "airtable.tables",
    `${plural(view.tables.length, "table")} in ${view.base.name || view.base.id}`,
    ["Id", "Name", "Primary field", "Fields (type)"],
    view.tables.map((one) => [
      one.id,
      one.name,
      dash(one.primary),
      one.fields.map((field) => `${field.name} (${field.type})`).join(", "),
    ]),
    view,
  );
const recordsOutput = (view: RecordList) =>
  list(
    "airtable.records",
    `${plural(view.records.length, "record")} in ${view.table.name || view.table.id}${view.search ? ` matching “${view.search}”` : ""}`,
    ["Id", ...view.fields],
    view.records.map((one) => [one.id, ...view.fields.map((name) => dash(cell(one.fields[name])))]),
    view,
  );

function recordOutput(view: RecordView): { [key: string]: Json } {
  const { record, table } = view;
  const meta: [string, string][] = [
    ["Table", table.name || table.id],
    ["Id", record.id],
    ["Created", stamp(record.created)],
    ["Link", `https://airtable.com/${view.base.id}/${table.id}/${record.id}`],
  ];
  const order = table.fields.map((one) => one.name);
  const names = [
    ...order.filter((name) => name in record.fields),
    ...Object.keys(record.fields).filter((name) => !order.includes(name)),
  ];
  const body = names.map((name) => `${name}: ${cell(record.fields[name])}`);
  return {
    type: "airtable.record",
    summary: clip(
      `${cell(record.fields[table.primary]) || record.id} (${plural(names.length, "field")})`,
      500,
    ),
    meta: meta
      .filter(([, value]) => value !== "")
      .map(([key, value]) => ({ key, value: clip(value, 400) })),
    columns: [],
    rows: [],
    text: cut(body.join("\n"), TEXT_CHARS),
    truncated: view.truncated,
    next_offset: "",
    notes: view.truncated
      ? ["The host cut a response at its size cap; some fields may be missing."]
      : [],
  };
}

/** The field names a records read asks for: the call's, checked against the table, else the table's first few. */
function chosen(args: Args, table: Table): string[] | undefined {
  const given = args["fields"];
  if (given === undefined) return table.fields.length ? fieldsFor(table, MODEL_FIELDS) : undefined;
  if (
    !Array.isArray(given) ||
    given.length > MAX_FIELDS ||
    given.some((one) => typeof one !== "string")
  )
    throw new AirtableError(`fields is a list of at most ${MAX_FIELDS} field names.`);
  const names = given as string[];
  const unknown = table.fields.length
    ? names.find((name) => !table.fields.some((one) => one.name === name))
    : undefined;
  if (unknown !== undefined)
    throw new AirtableError(
      `${table.name} has no field “${unknown}”; read the table list for its fields.`,
    );
  return names;
}

/** airtable_read: the bases, a base's tables, a table's records (searchable, paged) or one record. */
export async function readTool(
  args: Args,
  api: Airtable,
  config: Configuration,
): Promise<ToolResult> {
  const kind = str(args, "kind");
  if (!(KINDS as readonly string[]).includes(kind ?? ""))
    throw new AirtableError(`kind is one of ${KINDS.join(", ")}`);
  const limit = integer(args, "limit") ?? config.limit;
  if (limit > 25) throw new AirtableError("limit is at most 25");
  const offset = str(args, "offset") ?? "";
  if (kind === "bases") {
    const opened = await loadBases(api, offset);
    return { output: basesOutput(opened), opened };
  }
  const baseId = idOf("base", (str(args, "base") ?? "").trim());
  const base = { id: baseId, name: "", permission: "" };
  if (kind === "tables") {
    const opened = await loadTables(api, base);
    return { output: tablesOutput(opened), opened };
  }
  const table = await findTable(api, baseId, (str(args, "table") ?? "").trim());
  if (kind === "record") {
    const opened = await loadRecord(api, base, table, (str(args, "id") ?? "").trim());
    return { output: recordOutput(opened), opened };
  }
  const fields = chosen(args, table);
  const search = str(args, "search") ?? "";
  const formula = str(args, "formula") ?? "";
  if (formula.length > 500) throw new AirtableError("formula is at most 500 characters.");
  const opened = await loadRecords(api, base, table, {
    limit,
    ...(fields ? { fields } : {}),
    search,
    formula,
    offset,
  });
  return { output: recordsOutput(opened), opened };
}

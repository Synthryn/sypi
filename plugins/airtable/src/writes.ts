import { AirtableError, idOf, type Airtable } from "./api.ts";
import { parseLines, values, type Values } from "./fields.ts";
import { clip, title, type Table } from "./models.ts";
import { findTable } from "./read.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  /** Where it goes and how: the table, the record and the request line. */
  readonly target: string;
  /** Exactly the JSON body that is sent; a delete has none. */
  readonly preview: string;
  /** A line the card adds above the buttons, for a change that cannot be taken back. */
  readonly warn?: string;
  /** The request's method, which a destination must cover. */
  readonly method: "POST" | "PATCH" | "DELETE";
  /** The record it changes or removes; absent for a create. */
  readonly record?: string;
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: Airtable) => Promise<string>;
}
export type Args = Readonly<Record<string, unknown>>;
export const WRITES = ["airtable_update"];
export const ACTIONS = ["create", "update", "delete"] as const;
/** The longest value the plugin sends in one field; the host takes a request body of 16 KiB, JSON escapes included. */
export const MAX_TEXT = 8000;
const BODY_BYTES = 15_000;
const NO_BODY = "(no request body)";

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new AirtableError(`${key} must be text`);
  return value;
}
/** The body as the card shows it and Airtable receives it. */
const shown = (body: unknown) => JSON.stringify(body, null, 2);
const bodyOf = (given: Values) => ({
  fields: given.fields,
  ...(given.typecast ? { typecast: true } : {}),
});
const fits = (body: unknown) => {
  if (Buffer.byteLength(JSON.stringify(body)) > BODY_BYTES)
    throw new AirtableError("The values are too long to send once encoded; shorten them.");
};
const label = (table: Table) => table.name || table.id;

/** Where a write goes. `table` is given when the panel already knows its fields. */
export interface Place {
  readonly base: string;
  readonly table: string;
  readonly known?: Table | undefined;
}
const tableOf = (api: Airtable, at: Place) =>
  at.known && at.known.id === at.table ? at.known : findTable(api, at.base, at.table);
const url = (root: string, at: Place, id?: string) =>
  `${root}/${at.base}/${at.table}${id === undefined ? "" : `/${id}`}`;

/** A new record: the exact body, with the table's field types applied to what was typed. */
export async function describeCreate(
  api: Airtable,
  at: Place,
  entered: (table: Table | undefined) => Values,
  root: string,
): Promise<Staged> {
  idOf("base", at.base);
  idOf("table", at.table);
  const table = await tableOf(api, at);
  const body = bodyOf(entered(table.fields.length ? table : undefined));
  fits(body);
  return {
    action: `Create a record in ${clip(label(table), 60)}`,
    target: `${label(table)} · POST ${url(root, at)}`,
    preview: shown(body),
    method: "POST",
    run: async (client) => {
      const made = await client.create(at.base, at.table, body);
      return `created a record in ${clip(label(table), 60)}${made ? ` (${made.id})` : ""}`;
    },
  };
}

/** A change to some fields of one record (PATCH leaves the others alone), after looking the record up. */
export async function describeUpdate(
  api: Airtable,
  at: Place,
  id: string,
  entered: (table: Table | undefined) => Values,
  root: string,
): Promise<Staged> {
  idOf("record", id);
  const table = await tableOf(api, at);
  const body = bodyOf(entered(table.fields.length ? table : undefined));
  fits(body);
  const { found } = await api.record(at.base, at.table, id);
  const name = title(found, table.primary);
  return {
    action: `Update ${clip(name, 60)}`,
    target: `${name} (${id}) in ${label(table)} · PATCH ${url(root, at, id)}`,
    preview: shown(body),
    method: "PATCH",
    record: id,
    run: async (client) => {
      await client.update(at.base, at.table, id, body);
      return `updated ${clip(name, 60)}`;
    },
  };
}

/** A delete is a card like any write: the record and the DELETE line, and nothing sent until Approve. */
export async function describeDelete(
  api: Airtable,
  at: Place,
  id: string,
  root: string,
): Promise<Staged> {
  idOf("record", id);
  const table = await tableOf(api, at);
  const { found } = await api.record(at.base, at.table, id);
  const name = title(found, table.primary);
  return {
    action: `Delete ${clip(name, 60)}`,
    target: `${name} (${id}) in ${label(table)} · DELETE ${url(root, at, id)}`,
    preview: NO_BODY,
    warn: "This removes the record from the table; there is no undo here.",
    method: "DELETE",
    record: id,
    run: async (client) => {
      if (!(await client.remove(at.base, at.table, id)))
        throw new AirtableError("Airtable did not delete it.");
      return `deleted ${clip(name, 60)}`;
    },
  };
}

/** `fields`: the model's `[{name, value}]` pairs. */
function pairsOf(args: Args): [string, string][] {
  const given = args["fields"];
  if (!Array.isArray(given) || given.length === 0)
    throw new AirtableError("fields is required: a list of {name, value}.");
  return given.map((entry) => {
    const one = entry as Record<string, unknown>;
    if (typeof one["name"] !== "string" || typeof one["value"] !== "string")
      throw new AirtableError("each field is {name, value}, both text.");
    if (one["value"].length > MAX_TEXT)
      throw new AirtableError(`a value is at most ${MAX_TEXT} characters.`);
    return [one["name"], one["value"]];
  });
}

export function describeWrite(
  tool: string,
  args: Args,
  api: Airtable,
  root: string,
): Promise<Staged> {
  if (tool !== "airtable_update") throw new AirtableError(`Unknown tool ${tool}`);
  const action = str(args, "action");
  const at: Place = {
    base: (str(args, "base") ?? "").trim(),
    table: (str(args, "table") ?? "").trim(),
  };
  if (!(ACTIONS as readonly (string | undefined)[]).includes(action))
    throw new AirtableError(`action is one of ${ACTIONS.join(", ")}`);
  if (action === "create")
    return describeCreate(api, at, (table) => values(pairsOf(args), table), root);
  const id = (str(args, "id") ?? "").trim();
  if (id === "") throw new AirtableError("id is required: the record id (rec…).");
  if (action === "delete") return describeDelete(api, at, id, root);
  return describeUpdate(api, at, id, (table) => values(pairsOf(args), table), root);
}

/** The text typed in the panel's field, as `Field: value` lines. */
export const typed = (body: string) => (table: Table | undefined) => parseLines(body, table);

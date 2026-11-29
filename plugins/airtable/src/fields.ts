import { AirtableError } from "./api.ts";
import { RECORD_ID } from "./config.ts";
import type { Table } from "./models.ts";

/** What a write puts in a record: field values by name, and whether Airtable must convert them (the table is unknown). */
export interface Values {
  readonly fields: Record<string, unknown>;
  readonly typecast: boolean;
}

const TEXT = new Set([
  "singleLineText",
  "multilineText",
  "richText",
  "email",
  "url",
  "phoneNumber",
  "singleSelect",
]);
const NUMBER = new Set(["number", "currency", "rating", "duration"]);
const YES = /^(true|yes|y|1|x|✓|checked)$/iu;
const NO = /^(false|no|n|0|unchecked)?$/iu;

/** One value as the field's JSON type; text that cannot be that type is refused, not guessed. */
function coerce(name: string, type: string, raw: string): unknown {
  if (TEXT.has(type)) return raw === "" ? null : raw;
  if (NUMBER.has(type)) {
    if (raw === "") return null;
    const number = Number(raw.replaceAll(/[\s,$]/gu, ""));
    if (!Number.isFinite(number)) throw new AirtableError(`${name} takes a number, not “${raw}”.`);
    return number;
  }
  if (type === "checkbox") {
    if (YES.test(raw)) return true;
    if (NO.test(raw)) return false;
    throw new AirtableError(`${name} is a checkbox: use yes or no, not “${raw}”.`);
  }
  if (type === "multipleSelects" || type === "multipleRecordLinks") {
    const items = raw
      .split(",")
      .map((one) => one.trim())
      .filter(Boolean);
    if (type === "multipleRecordLinks" && !items.every((one) => RECORD_ID.test(one)))
      throw new AirtableError(`${name} links records: give record ids (rec…) separated by commas.`);
    return items;
  }
  if (type === "date") {
    if (raw === "") return null;
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(raw) || Number.isNaN(Date.parse(raw)))
      throw new AirtableError(`${name} is a date such as 2026-12-04.`);
    return raw;
  }
  if (type === "dateTime") {
    if (raw === "") return null;
    if (Number.isNaN(Date.parse(raw)))
      throw new AirtableError(`${name} is a date and time such as 2026-12-04T09:30:00Z.`);
    return raw;
  }
  throw new AirtableError(
    `${name} (${type}) cannot be changed here: Airtable computes it or it needs a file.`,
  );
}

/** Field values from (name, text) pairs, checked against the table's fields when they are known. */
export function values(
  pairs: readonly (readonly [string, string])[],
  table: Table | undefined,
): Values {
  if (pairs.length === 0) throw new AirtableError("Name at least one field and its value.");
  const fields: Record<string, unknown> = {};
  for (const [given, raw] of pairs) {
    const known = table?.fields.find(
      (one) => one.name === given || one.name.toLowerCase() === given.toLowerCase(),
    );
    if (table && !known)
      throw new AirtableError(
        `${table.name} has no field “${given}”. Its fields: ${table.fields
          .slice(0, 12)
          .map((one) => one.name)
          .join(", ")}.`,
      );
    const name = known?.name ?? given;
    if (name in fields) throw new AirtableError(`${name} is given twice.`);
    fields[name] = known ? coerce(name, known.type, raw.trim()) : raw.trim();
  }
  return { fields, typecast: table === undefined };
}

/**
 * `Field: value` lines. A line that does not start with a field of the table continues the value above it, so a
 * long text may have line breaks. Without the table, every `Name:` line starts a field.
 */
export function parseLines(body: string, table: Table | undefined): Values {
  const pairs: [string, string][] = [];
  const names = new Set(table?.fields.map((one) => one.name.toLowerCase()));
  for (const line of body.split("\n")) {
    const colon = line.indexOf(":");
    const head = line.slice(0, colon).trim();
    const starts = colon > 0 && (table ? names.has(head.toLowerCase()) : head.length <= 100);
    if (starts) pairs.push([head, line.slice(colon + 1)]);
    else if (pairs.length > 0) (pairs[pairs.length - 1] as [string, string])[1] += `\n${line}`;
    else if (line.trim() !== "")
      throw new AirtableError(
        table && colon > 0
          ? `${table.name} has no field “${head}”.`
          : "Write one field per line as Field: value.",
      );
  }
  return values(pairs, table);
}

/**
 * The filterByFormula for a search: the text found, case-insensitive, in any of the named fields. A name Airtable's
 * formula syntax cannot hold (a line break) is left out.
 */
export function searchFormula(words: string, names: readonly string[]): string {
  const needle = words.trim().toLowerCase().replaceAll(/\s+/gu, " ");
  if (needle === "") throw new AirtableError("Give the words to search for.");
  if (needle.length > 200) throw new AirtableError("Search for at most 200 characters.");
  const quoted = JSON.stringify(needle);
  const terms = names
    .filter((name) => !/[\n\r]/u.test(name))
    .slice(0, 8)
    .map((name) => `FIND(${quoted},LOWER({${name.replaceAll(/[\\}]/gu, "\\$&")}}&""))`);
  if (terms.length === 0) throw new AirtableError("This table has no field to search.");
  return terms.length === 1 ? (terms[0] as string) : `OR(${terms.join(",")})`;
}

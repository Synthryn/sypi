import { AirtableError } from "./api.ts";
import { BASE_ID, RECORD_ID, TABLE_ID } from "./config.ts";

export const USAGE =
  "Use /airtable (the bases), /airtable appXXXXXXXXXXXXXX (its tables), /airtable appXXXXXXXXXXXXXX tblXXXXXXXXXXXXXX (a table's records), add recXXXXXXXXXXXXXX for one record, search <words> inside a table, or #2 (a number from the list shown)";

export interface Words {
  /** What to list: the bases; undefined for the view on screen. */
  readonly show: "bases" | undefined;
  readonly base: string;
  readonly table: string;
  readonly record: string;
  /** The words after `search`, or "". */
  readonly search: string;
  /** A row number named (`#2`), or 0. */
  readonly number: number;
}

/** `/airtable [bases|<app> [<tbl> [<rec>]]|search <words>|#number]`. */
export function words(said: string): Words {
  const out = {
    show: undefined as Words["show"],
    base: "",
    table: "",
    record: "",
    search: "",
    number: 0,
  };
  const parts = said.trim().split(/\s+/u).filter(Boolean);
  for (const [at, word] of parts.entries()) {
    const marked = /^#(\d{1,4})$/u.exec(word);
    if (marked) out.number = Number(marked[1]);
    else if (word === "bases") out.show = "bases";
    else if (word === "refresh") continue;
    else if (word === "search") {
      out.search = parts.slice(at + 1).join(" ");
      if (out.search === "") throw new AirtableError(USAGE);
      break;
    } else if (BASE_ID.test(word)) out.base = word;
    else if (TABLE_ID.test(word)) out.table = word;
    else if (RECORD_ID.test(word)) out.record = word;
    else throw new AirtableError(USAGE);
  }
  if ((out.table !== "" && out.base === "") || (out.record !== "" && out.table === ""))
    throw new AirtableError(USAGE);
  return out;
}

import { ID, IncidentsError } from "./api.ts";

export const USAGE =
  "Use /incidents, /incidents triggered, /incidents resolved, /incidents oncall, /incidents Q2K8F1AB3C4D5 (an incident id) or /incidents #1234 (a number from the list shown)";
const FILTERS = ["open", "triggered", "acknowledged", "resolved"] as const;

export interface Words {
  /** What to list: a status filter, or on-call shifts; undefined for the default (open incidents). */
  readonly show: (typeof FILTERS)[number] | "oncall" | undefined;
  /** An incident id named, or "". */
  readonly id: string;
  /** An incident number named (`#1234`), or 0. */
  readonly number: number;
}

/** `/incidents [open|triggered|acknowledged|resolved|oncall] [id|#number]`. */
export function words(said: string): Words {
  let show: Words["show"];
  let id = "";
  let number = 0;
  for (const word of said.trim().split(/\s+/u).filter(Boolean)) {
    const marked = /^#(\d{1,9})$/u.exec(word);
    if (marked) number = Number(marked[1]);
    else if (word === "oncall" || word === "on-call") show = "oncall";
    else if ((FILTERS as readonly string[]).includes(word)) show = word as Words["show"];
    else if (word === "refresh") continue;
    else if (ID.test(word)) id = word;
    else throw new IncidentsError(USAGE);
  }
  return { show, id, number };
}

import { ClickUpError } from "./api.ts";
import { NUM, TASK_ID } from "./config.ts";

export const USAGE =
  "Use /clickup, /clickup workspaces, /clickup 86a1b2c3d (a task id), /clickup list 901100000001 or /clickup #2 (a number from the list shown)";

export interface Words {
  /** What to list: my tasks or the workspaces; undefined for the view on screen (my tasks at first). */
  readonly show: "mine" | "browse" | undefined;
  /** A task or list id named, or "". */
  readonly id: string;
  /** Whether `id` is a list. */
  readonly list: boolean;
  /** A row number named (`#2`), or 0. */
  readonly number: number;
}

/** `/clickup [mine|workspaces|list <id>|<task id>|#number]`. */
export function words(said: string): Words {
  let show: Words["show"];
  let id = "";
  let list = false;
  let number = 0;
  for (const word of said.trim().split(/\s+/u).filter(Boolean)) {
    const marked = /^#(\d{1,4})$/u.exec(word);
    if (marked) number = Number(marked[1]);
    else if (word === "mine" || word === "tasks") show = "mine";
    else if (word === "workspaces" || word === "spaces" || word === "browse") show = "browse";
    else if (word === "list") list = true;
    else if (word === "refresh") continue;
    else if (TASK_ID.test(word)) id = word;
    else throw new ClickUpError(USAGE);
  }
  if (list && !NUM.test(id)) throw new ClickUpError(USAGE);
  return { show, id, list, number };
}

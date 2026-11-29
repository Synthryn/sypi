import { AsanaError } from "./api.ts";
import { GID } from "./config.ts";

export const USAGE =
  "Use /asana, /asana projects, /asana 1200000000000001 (a task id), /asana project 1200000000000002 or /asana #2 (a number from the list shown)";

export interface Words {
  /** What to list: my tasks or the projects; undefined for the list on screen (my tasks at first). */
  readonly show: "tasks" | "projects" | undefined;
  /** A task or project id named, or "". */
  readonly id: string;
  /** Whether `id` is a project. */
  readonly project: boolean;
  /** A row number named (`#2`), or 0. */
  readonly number: number;
}

/** `/asana [tasks|projects|project <id>|<task id>|#number]`. */
export function words(said: string): Words {
  let show: Words["show"];
  let id = "";
  let project = false;
  let number = 0;
  for (const word of said.trim().split(/\s+/u).filter(Boolean)) {
    const marked = /^#(\d{1,4})$/u.exec(word);
    if (marked) number = Number(marked[1]);
    else if (word === "tasks" || word === "mine") show = "tasks";
    else if (word === "projects") show = "projects";
    else if (word === "project") project = true;
    else if (word === "refresh") continue;
    else if (GID.test(word)) id = word;
    else throw new AsanaError(USAGE);
  }
  if (project && id === "") throw new AsanaError(USAGE);
  return { show, id, project, number };
}

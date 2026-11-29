import { TodoistError } from "./api.ts";

export const USAGE =
  "Use /todoist (Today), /todoist upcoming, /todoist projects, /todoist labels, /todoist project <name or id>, /todoist label <name>, /todoist <task id> or /todoist #2 (a number from the list shown)";

export interface Words {
  /** What to list; undefined for the view on screen (Today at first). */
  readonly show: "today" | "upcoming" | "projects" | "labels" | undefined;
  /** A task id named, or "". */
  readonly id: string;
  /** A project name or id whose tasks to list, or "". */
  readonly project: string;
  /** A label name whose tasks to list, or "". */
  readonly label: string;
  /** A row number named (`#2`), or 0. */
  readonly number: number;
}
const SHOW = ["today", "upcoming", "projects", "labels"] as const;
/** A bare word is a task id only when it looks like one: digits, or a long alphanumeric token. */
const TASK_ID = /^(\d{1,32}|[A-Za-z0-9]{12,40})$/u;

/** `/todoist [today|upcoming|projects|labels|project <name|id>|label <name>|<task id>|#number]`. */
export function words(said: string): Words {
  const parts = said.trim().split(/\s+/u).filter(Boolean);
  let show: Words["show"];
  let id = "";
  let project = "";
  let label = "";
  let number = 0;
  for (const [at, word] of parts.entries()) {
    const marked = /^#(\d{1,4})$/u.exec(word);
    const rest = parts.slice(at + 1).join(" ");
    if (marked) number = Number(marked[1]);
    else if ((SHOW as readonly string[]).includes(word)) show = word as Words["show"];
    else if (word === "refresh" || word === "task") continue;
    else if (word === "project" || word === "label") {
      if (rest === "" || rest.length > 100) throw new TodoistError(USAGE);
      if (word === "project") project = rest;
      else label = rest.replace(/^@/u, "");
      break;
    } else if (TASK_ID.test(word)) id = word;
    else throw new TodoistError(USAGE);
  }
  return { show, id, project, label, number };
}

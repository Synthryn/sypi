import { AsanaError, type Asana } from "./api.ts";
import { GID } from "./config.ts";
import { clip, type Task } from "./models.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  /** Where it goes and how: the task and the request line. */
  readonly target: string;
  /** Exactly the JSON body that is sent. */
  readonly preview: string;
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: Asana) => Promise<string>;
}
export type Args = Readonly<Record<string, unknown>>;
export const WRITES = ["asana_update"];
export const ACTIONS = ["complete", "uncomplete", "comment", "create"] as const;
/** The longest comment or notes text the plugin sends; the host takes a request body of 16 KiB, JSON escapes included. */
export const MAX_TEXT = 8000;
export const MAX_NAME = 500;
const BODY_BYTES = 15_000;

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new AsanaError(`${key} must be text`);
  return value;
}
/** The body as the card shows it and Asana receives it. */
const shown = (data: Record<string, unknown>) => JSON.stringify({ data }, null, 2);
const name = (found: Task) => `${found.name ? clip(found.name, 120) : found.gid} (${found.gid})`;
const fits = (data: Record<string, unknown>) => {
  if (Buffer.byteLength(JSON.stringify({ data })) > BODY_BYTES)
    throw new AsanaError("The text is too long to send once encoded; shorten it.");
};

/** Completing or reopening, after looking the task up so the card names it and refuses a no-op. */
export async function describeDone(
  api: Asana,
  gid: string,
  completed: boolean,
  base: string,
): Promise<Staged> {
  const { found } = await api.task(gid);
  if (found.done === completed)
    throw new AsanaError(`${name(found)} is already ${completed ? "complete" : "incomplete"}.`);
  return {
    action: `${completed ? "Complete" : "Reopen"} ${clip(found.name, 60) || found.gid}`,
    target: `${name(found)} · PUT ${base}/tasks/${found.gid}`,
    preview: shown({ completed }),
    run: async (client) => {
      const now = await client.setDone(found.gid, completed);
      return `${clip(found.name, 60) || found.gid} is ${now ? "complete" : "incomplete"}`;
    },
  };
}

/** A comment on a task: the exact text Asana will receive. */
export async function describeComment(
  api: Asana,
  gid: string,
  body: string,
  base: string,
): Promise<Staged> {
  const content = body.trim();
  if (content === "") throw new AsanaError("text is required");
  if (content.length > MAX_TEXT)
    throw new AsanaError(
      `The comment is ${content.length} characters; the limit is ${MAX_TEXT}. Shorten it.`,
    );
  fits({ text: content });
  const { found } = await api.task(gid);
  return {
    action: `Comment on ${clip(found.name, 60) || found.gid}`,
    target: `${name(found)} · POST ${base}/tasks/${found.gid}/stories`,
    preview: shown({ text: content }),
    run: async (client) => {
      const story = await client.addComment(found.gid, content);
      return `commented on ${clip(found.name, 60) || found.gid}${story ? ` (story ${story})` : ""}`;
    },
  };
}

/** A new task assigned to me, in the workspace and optionally a project: the exact request body on the card. */
export async function describeCreate(api: Asana, args: Args, base: string): Promise<Staged> {
  const title = (str(args, "name") ?? "").trim();
  if (title === "") throw new AsanaError("name is required");
  if (title.length > MAX_NAME)
    throw new AsanaError(`The name is ${title.length} characters; the limit is ${MAX_NAME}.`);
  const notes = (str(args, "notes") ?? "").trim();
  if (notes.length > MAX_TEXT) throw new AsanaError(`notes are at most ${MAX_TEXT} characters.`);
  const dueOn = str(args, "due_on") ?? "";
  if (dueOn !== "" && (!/^\d{4}-\d{2}-\d{2}$/u.test(dueOn) || Number.isNaN(Date.parse(dueOn))))
    throw new AsanaError("due_on is a date such as 2026-12-04.");
  const gid = str(args, "project") ?? "";
  if (gid !== "" && !GID.test(gid)) throw new AsanaError("project is a project id (digits only).");
  const [space, chosen] = await Promise.all([
    api.workspace(),
    gid === "" ? undefined : api.projectNamed(gid),
  ]);
  const data = {
    name: title,
    workspace: space.gid,
    assignee: "me",
    ...(chosen ? { projects: [chosen.gid] } : {}),
    ...(notes === "" ? {} : { notes }),
    ...(dueOn === "" ? {} : { due_on: dueOn }),
  };
  fits(data);
  return {
    action: `Create “${clip(title, 60)}”`,
    target: `${chosen ? `in ${clip(chosen.name, 80)} · ` : ""}POST ${base}/tasks`,
    preview: shown(data),
    run: async (client) => {
      const made = await client.create(data);
      return `created “${clip(title, 60)}”${made ? ` (${made.gid})` : ""}`;
    },
  };
}

export function describeWrite(tool: string, args: Args, api: Asana, base: string): Promise<Staged> {
  if (tool !== "asana_update") throw new AsanaError(`Unknown tool ${tool}`);
  const action = str(args, "action");
  if (action === "create") return describeCreate(api, args, base);
  const id = (str(args, "id") ?? "").trim();
  if (id === "") throw new AsanaError("id is required");
  if (action === "comment") return describeComment(api, id, str(args, "text") ?? "", base);
  if (action === "complete" || action === "uncomplete")
    return describeDone(api, id, action === "complete", base);
  throw new AsanaError(`action is one of ${ACTIONS.join(", ")}`);
}

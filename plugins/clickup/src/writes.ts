import { ClickUpError, type ClickUp } from "./api.ts";
import { NUM } from "./config.ts";
import { clip, noonOf, type Task } from "./models.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  /** Where it goes and how: the task and the request line. */
  readonly target: string;
  /** Exactly the JSON body that is sent. */
  readonly preview: string;
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: ClickUp) => Promise<string>;
}
export type Args = Readonly<Record<string, unknown>>;
/** The model's arguments: a JSON object. */
export function toolArguments(input: unknown): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ClickUpError("Invalid input");
  return input as Args;
}
export const WRITES = ["clickup_update"];
export const ACTIONS = ["status", "due", "comment", "create"] as const;
/** The longest comment or description the plugin sends; the host takes a request body of 16 KiB, JSON escapes included. */
export const MAX_TEXT = 8000;
export const MAX_NAME = 500;
const BODY_BYTES = 15_000;

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ClickUpError(`${key} must be text`);
  return value;
}
/** The body as the card shows it and ClickUp receives it. */
const shown = (body: Record<string, unknown>) => JSON.stringify(body, null, 2);
const name = (found: Task) => `${found.name ? clip(found.name, 120) : found.id} (${found.id})`;
const label = (found: Task) => clip(found.name, 60) || found.id;
const fits = (body: Record<string, unknown>) => {
  if (Buffer.byteLength(JSON.stringify(body)) > BODY_BYTES)
    throw new ClickUpError("The text is too long to send once encoded; shorten it.");
};
/** A date typed as 2026-12-04; throws when it is not one. */
const day = (value: string, what: string): number => {
  const ms = noonOf(value);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw new ClickUpError(`${what} is a date such as 2026-12-04.`);
  return ms;
};

/** A status change, after looking the task and its list's statuses up so the card names it and refuses a wrong name. */
export async function describeStatus(
  api: ClickUp,
  id: string,
  status: string,
  base: string,
): Promise<Staged> {
  const { found } = await api.task(id);
  const { statuses } = await api.listNamed(found.listId);
  const wanted = status.trim().toLowerCase();
  const target = statuses.find((one) => one.name.toLowerCase() === wanted);
  if (!target)
    throw new ClickUpError(
      `“${clip(status, 60)}” is not a status of ${found.listName || "the list"}: ${statuses.map((one) => one.name).join(", ")}.`,
    );
  if (target.name === found.status.name)
    throw new ClickUpError(`${name(found)} is already ${target.name}.`);
  return {
    action: `${label(found)} → ${target.name}`,
    target: `${name(found)} · PUT ${base}/task/${found.id}`,
    preview: shown({ status: target.name }),
    run: async (client) =>
      `${label(found)} is now ${await client.setStatus(found.id, target.name)}`,
  };
}

/** A due date for a task, or none to clear it. A date without a time is sent as noon UTC, the same calendar day almost everywhere. */
export async function describeDue(
  api: ClickUp,
  id: string,
  dueOn: string,
  base: string,
): Promise<Staged> {
  const clear = dueOn === "none";
  const body = clear
    ? { due_date: null }
    : { due_date: day(dueOn, "due_on"), due_date_time: false };
  const { found } = await api.task(id);
  return {
    action: clear ? `Clear the due date of ${label(found)}` : `Due ${dueOn}: ${label(found)}`,
    target: `${name(found)} · PUT ${base}/task/${found.id}`,
    preview: shown(body),
    run: async (client) => {
      await client.setDue(found.id, body);
      return clear ? `${label(found)} has no due date` : `${label(found)} is due ${dueOn}`;
    },
  };
}

/** A comment on a task: the exact text ClickUp will receive. */
export async function describeComment(
  api: ClickUp,
  id: string,
  text: string,
  base: string,
): Promise<Staged> {
  const content = text.trim();
  if (content === "") throw new ClickUpError("text is required");
  if (content.length > MAX_TEXT)
    throw new ClickUpError(
      `The comment is ${content.length} characters; the limit is ${MAX_TEXT}. Shorten it.`,
    );
  const body = { comment_text: content, notify_all: false };
  fits(body);
  const { found } = await api.task(id);
  return {
    action: `Comment on ${label(found)}`,
    target: `${name(found)} · POST ${base}/task/${found.id}/comment`,
    preview: shown(body),
    run: async (client) => {
      const made = await client.addComment(found.id, body);
      return `commented on ${label(found)}${made ? ` (comment ${made})` : ""}`;
    },
  };
}

/** A new task in a list, assigned to me: the exact request body on the card. */
export async function describeCreate(api: ClickUp, args: Args, base: string): Promise<Staged> {
  const title = (str(args, "name") ?? "").trim();
  if (title === "") throw new ClickUpError("name is required");
  if (title.length > MAX_NAME)
    throw new ClickUpError(`The name is ${title.length} characters; the limit is ${MAX_NAME}.`);
  const description = (str(args, "description") ?? "").trim();
  if (description.length > MAX_TEXT)
    throw new ClickUpError(`description is at most ${MAX_TEXT} characters.`);
  const dueOn = str(args, "due_on") ?? "";
  const dated = dueOn !== "" && dueOn !== "none";
  const due = dated ? day(dueOn, "due_on") : 0;
  const listId = (str(args, "list_id") ?? "").trim();
  if (!NUM.test(listId)) throw new ClickUpError("list_id is a list id (digits only).");
  const [{ found: list }, me] = await Promise.all([api.listNamed(listId), api.me()]);
  const body = {
    name: title,
    ...(description === "" ? {} : { description }),
    assignees: [Number(me.id)],
    ...(dated ? { due_date: due, due_date_time: false } : {}),
  };
  fits(body);
  return {
    action: `Create “${clip(title, 60)}”`,
    target: `in ${clip(list.name, 80)} · POST ${base}/list/${list.id}/task`,
    preview: shown(body),
    run: async (client) => {
      const made = await client.create(list.id, body);
      return `created “${clip(title, 60)}”${made ? ` (${made})` : ""}`;
    },
  };
}

export function describeWrite(
  tool: string,
  args: Args,
  api: ClickUp,
  base: string,
): Promise<Staged> {
  if (tool !== "clickup_update") throw new ClickUpError(`Unknown tool ${tool}`);
  const action = str(args, "action");
  if (action === "create") return describeCreate(api, args, base);
  const id = (str(args, "id") ?? "").trim();
  if (id === "") throw new ClickUpError("id is required");
  if (action === "comment") return describeComment(api, id, str(args, "text") ?? "", base);
  if (action === "status") return describeStatus(api, id, str(args, "status") ?? "", base);
  if (action === "due") return describeDue(api, id, (str(args, "due_on") ?? "").trim(), base);
  throw new ClickUpError(`action is one of ${ACTIONS.join(", ")}`);
}

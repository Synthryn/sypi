import { TodoistError, type Todoist } from "./api.ts";
import { ID } from "./config.ts";
import { apiPriority, clip, type Project, type Task } from "./models.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  /** Where it goes and how: the task and the request line. */
  readonly target: string;
  /** Exactly the JSON body that is sent. */
  readonly preview: string;
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: Todoist) => Promise<string>;
  /** Set when the change completes or reopens a task, so the panel can list it for reopening. */
  readonly finished?: {
    readonly id: string;
    readonly content: string;
    readonly completed: boolean;
  };
}
export type Args = Readonly<Record<string, unknown>>;
export const WRITES = ["todoist_update"];
export const ACTIONS = [
  "complete",
  "reopen",
  "update",
  "comment",
  "create",
  "create_many",
] as const;
/** The longest comment or description the plugin sends; the host takes a request body of 16 KiB, JSON escapes included. */
export const MAX_TEXT = 8000;
export const MAX_NAME = 500;
const MAX_DUE = 200;
const MAX_LABELS = 10;
/** Tasks one approved batch creates, and the bytes of the card that lists them (the panel holds 16 KiB). */
export const MAX_BATCH = 25;
const BATCH_BYTES = 8000;
const BODY_BYTES = 15_000;
const NO_BODY = "(no request body)";

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TodoistError(`${key} must be text`);
  return value;
}
const shown = (body: unknown) => JSON.stringify(body, null, 2);
const name = (found: Pick<Task, "content" | "id">) =>
  `${found.content ? clip(found.content, 120) : found.id} (${found.id})`;
const title = (found: Pick<Task, "content" | "id">) => clip(found.content, 60) || found.id;
const fits = (body: unknown) => {
  if (Buffer.byteLength(JSON.stringify(body)) > BODY_BYTES)
    throw new TodoistError("The text is too long to send once encoded; shorten it.");
};

/** The task fields a call may set, checked and in the order the request sends them. */
function fields(args: Args, create: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const content = str(args, "content");
  if (create || content !== undefined) {
    const text = (content ?? "").trim();
    if (text === "") throw new TodoistError("content is required");
    if (text.length > MAX_NAME)
      throw new TodoistError(`content is ${text.length} characters; the limit is ${MAX_NAME}.`);
    body["content"] = text;
  }
  const description = str(args, "description");
  if (description !== undefined) {
    if (description.length > MAX_TEXT)
      throw new TodoistError(`description is at most ${MAX_TEXT} characters.`);
    if (description.trim() !== "" || !create) body["description"] = description.trim();
  }
  const project = str(args, "project_id");
  if (project !== undefined) {
    if (!create) throw new TodoistError("project_id can only be set on a new task.");
    if (!ID.test(project)) throw new TodoistError("project_id is a project id.");
    body["project_id"] = project;
  }
  const labels = args["labels"];
  if (labels !== undefined) {
    if (
      !Array.isArray(labels) ||
      labels.length > MAX_LABELS ||
      labels.some((one) => typeof one !== "string" || one.trim() === "" || one.length > 60)
    )
      throw new TodoistError(`labels is a list of at most ${MAX_LABELS} label names.`);
    body["labels"] = (labels as string[]).map((one) => one.trim());
  }
  const priority = str(args, "priority");
  if (priority !== undefined) {
    const api = apiPriority(priority);
    if (api === undefined) throw new TodoistError("priority is p1 (urgent), p2, p3 or p4.");
    body["priority"] = api;
  }
  const due = str(args, "due_string");
  if (due !== undefined) {
    if (due.trim().length > MAX_DUE)
      throw new TodoistError(`due_string is at most ${MAX_DUE} characters.`);
    if (due.trim() === "")
      throw new TodoistError("due_string is a date in words (“tomorrow 5pm”), or “no date”.");
    body["due_string"] = due.trim();
  }
  fits(body);
  return body;
}

/** Completing or reopening. Todoist lists only active tasks: a completed one is reopened by id. */
export async function describeDone(
  api: Todoist,
  id: string,
  completed: boolean,
  base: string,
  known?: { content: string },
): Promise<Staged> {
  let found: Pick<Task, "content" | "id"> = { id, content: known?.content ?? "" };
  try {
    const active = (await api.task(id)).found;
    if (active.done === completed)
      throw new TodoistError(
        `${name(active)} is already ${completed ? "complete" : "incomplete"}.`,
      );
    found = active;
  } catch (error) {
    // A completed task is not served by id: reopening it is expected to get a 404 here.
    if (completed || !(error instanceof TodoistError) || error.status !== 404) throw error;
  }
  return {
    action: `${completed ? "Complete" : "Reopen"} ${title(found)}`,
    target: `${name(found)} · POST ${base}/tasks/${id}/${completed ? "close" : "reopen"}`,
    preview: NO_BODY,
    finished: { id, content: found.content, completed },
    run: async (client) => {
      await (completed ? client.close(id) : client.reopen(id));
      return `${title(found)} is ${completed ? "complete" : "incomplete"}`;
    },
  };
}

/** Changes to a task: only the fields that differ from what it has now go in the body. */
export async function describeUpdate(
  api: Todoist,
  args: Args,
  id: string,
  base: string,
): Promise<Staged> {
  const wanted = fields(args, false);
  if (Object.keys(wanted).length === 0)
    throw new TodoistError(
      "Name what to change: content, description, due_string, priority or labels.",
    );
  const { found } = await api.task(id);
  const same: Record<string, unknown> = {
    content: found.content,
    description: found.description,
    priority: found.priority,
    due_string: found.dueString,
    labels: found.labels,
  };
  const body = Object.fromEntries(
    Object.entries(wanted).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(same[key]),
    ),
  );
  if (Object.keys(body).length === 0) throw new TodoistError(`${name(found)} already has that.`);
  const what = Object.keys(body).map((key) => (key === "due_string" ? "due date" : key));
  return {
    action: `Edit ${what.join(", ")} of ${title(found)}`,
    target: `${name(found)} · POST ${base}/tasks/${id}`,
    preview: shown(body),
    run: async (client) => {
      const made = await client.update(id, body);
      return `${title(made ?? found)} updated (${what.join(", ")})`;
    },
  };
}

/** A comment on a task: the exact text Todoist will receive. */
export async function describeComment(
  api: Todoist,
  id: string,
  text: string,
  base: string,
): Promise<Staged> {
  const content = text.trim();
  if (content === "") throw new TodoistError("text is required");
  if (content.length > MAX_TEXT)
    throw new TodoistError(
      `The comment is ${content.length} characters; the limit is ${MAX_TEXT}. Shorten it.`,
    );
  const body = { task_id: id, content };
  fits(body);
  const { found } = await api.task(id);
  return {
    action: `Comment on ${title(found)}`,
    target: `${name(found)} · POST ${base}/comments`,
    preview: shown(body),
    run: async (client) => {
      const made = await client.addComment(id, content);
      return `commented on ${title(found)}${made ? ` (comment ${made})` : ""}`;
    },
  };
}

/** The projects a set of bodies names, each checked to exist; one request however many tasks. */
async function named(api: Todoist, ids: string[]): Promise<Map<string, Project>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  if (wanted.length === 1) {
    const only = await api.project(wanted[0] ?? "");
    return new Map([[only.id, only]]);
  }
  const { items } = await api.projects();
  const known = new Map(items.map((one) => [one.id, one]));
  for (const id of wanted) if (!known.has(id)) throw new TodoistError(`No project ${id}.`);
  return known;
}

/** A new task: the exact request body on the card; due_string is Todoist's own natural-language date. */
export async function describeCreate(api: Todoist, args: Args, base: string): Promise<Staged> {
  const body = fields(args, true);
  const where = await named(
    api,
    typeof body["project_id"] === "string" ? [body["project_id"]] : [],
  );
  const project = where.get(String(body["project_id"]));
  const content = String(body["content"]);
  return {
    action: `Create “${clip(content, 60)}”`,
    target: `${project ? `in ${clip(project.name, 80)} · ` : ""}POST ${base}/tasks`,
    preview: shown(body),
    run: async (client) => {
      const made = await client.create(body);
      return `created “${clip(content, 60)}”${made ? ` (${made.id})` : ""}`;
    },
  };
}

/** Several new tasks (a SyPi todo list) behind one approval: the card lists every body, Approve sends them in order. */
export async function describeBatch(api: Todoist, args: Args, base: string): Promise<Staged> {
  const items = args["items"];
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_BATCH)
    throw new TodoistError(`items is a list of 1 to ${MAX_BATCH} tasks.`);
  const bodies = items.map((item, at) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new TodoistError(`items[${at}] must be an object.`);
    return fields(item as Args, true);
  });
  const preview = shown(bodies);
  if (Buffer.byteLength(preview) > BATCH_BYTES)
    throw new TodoistError(
      `The list is too long to show on one card (${BATCH_BYTES} bytes); send fewer or shorter tasks.`,
    );
  await named(
    api,
    bodies.flatMap((body) => (typeof body["project_id"] === "string" ? [body["project_id"]] : [])),
  );
  const count = bodies.length;
  return {
    action: `Create ${count} task${count === 1 ? "" : "s"}`,
    target: `POST ${base}/tasks, once per task, in this order`,
    preview,
    run: async (client) => {
      let done = 0;
      try {
        for (const body of bodies) {
          await client.create(body);
          done++;
        }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // Tasks before the failure exist: the model and the user must check Todoist before retrying the rest.
        throw new TodoistError(
          `created ${done} of ${count}; stopped at “${clip(textOf(bodies[done]?.["content"]), 60)}”: ${why}`,
          done > 0 || (error instanceof TodoistError && error.effects === "unknown")
            ? "unknown"
            : "none",
        );
      }
      return `created ${count} task${count === 1 ? "" : "s"}`;
    },
  };
}

export function describeWrite(
  tool: string,
  args: Args,
  api: Todoist,
  base: string,
): Promise<Staged> {
  if (tool !== "todoist_update") throw new TodoistError(`Unknown tool ${tool}`);
  const action = str(args, "action");
  if (action === "create") return describeCreate(api, args, base);
  if (action === "create_many") return describeBatch(api, args, base);
  const id = (str(args, "id") ?? "").trim();
  if (id === "") throw new TodoistError("id is required");
  if (!ID.test(id)) throw new TodoistError(`“${id}” is not a task id.`);
  if (action === "comment") return describeComment(api, id, str(args, "text") ?? "", base);
  if (action === "update") return describeUpdate(api, args, id, base);
  if (action === "complete" || action === "reopen")
    return describeDone(api, id, action === "complete", base);
  throw new TodoistError(`action is one of ${ACTIONS.join(", ")}`);
}

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

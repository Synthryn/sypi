import { ID } from "./config.ts";
import { parseLenient } from "./lenient.ts";
import {
  comment,
  label,
  list,
  project,
  record,
  task,
  text,
  type Comment,
  type Label,
  type Project,
  type Source,
  type Task,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST";
  /** Path and query below the API root, `/tasks?...`. */
  readonly path: string;
  /** The JSON body as text; empty for a GET and for close/reopen. */
  readonly body: string;
  /** Whether the request changes something: a failure then leaves the outcome unknown. */
  readonly mutating: boolean;
}
export interface HttpResponse {
  readonly status: number;
  readonly body: string;
  readonly truncated: boolean;
  /** Set when the host withheld the body (credentialed destination, redirect, encoding). */
  readonly withheld?: string;
}
export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

/** `effects` is "none" unless a write may already have been delivered when it failed. */
export class TodoistError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
    /** The HTTP status that caused it, 0 when none did. */
    readonly status = 0,
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Todoist refused the token; it is missing, wrong or revoked (store the API token with the bearer scheme in the HTTP API connection).",
  403: "The token may not do this.",
  404: "Not found: it does not exist, was already completed (the API lists only active tasks), or the token cannot see it.",
  429: "Todoist's rate limit was reached; wait a minute.",
};

/** A list: Todoist's REST v2 does not page, so everything the host let through is here. */
export interface Page<T> {
  readonly items: T[];
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
const enc = encodeURIComponent;
/** The Todoist filter queries the day views use. */
export const TODAY = "today | overdue";
export const upcoming = (days: number) => `next ${days} days`;

export class Todoist {
  constructor(
    private readonly http: Transport,
    /** How many days the Upcoming view looks ahead. */
    private readonly days = 7,
  ) {}

  /** The answer's JSON and whether the host cut it short. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: unknown; truncated: boolean }> {
    const response = await this.http({
      method,
      path,
      body: payload === undefined ? "" : JSON.stringify(payload),
      mutating,
    });
    if (response.withheld && !mutating)
      throw new TodoistError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    const ok = response.status >= 200 && response.status < 300;
    // A destination that withholds credentialed bodies still reports the status of a write.
    if (response.withheld && ok) return { data: {}, truncated: false };
    let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
    try {
      parsed = parseLenient(response.body);
    } catch {
      // handled below
    }
    if (!ok) {
      const body = record(parsed.value);
      // Todoist answers an error with a plain sentence, sometimes as JSON.
      const said =
        text(body["error"]) ||
        text(body["message"]) ||
        (typeof parsed.value === "string"
          ? parsed.value
          : parsed.value === undefined
            ? response.body
            : "");
      throw new TodoistError(
        [`HTTP ${response.status}`, said.trim().slice(0, 200), STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": ")
          .slice(0, 600),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
        response.status,
      );
    }
    // A write the server accepted is done even if its answer was empty (close and reopen answer 204) or cut.
    if (parsed.value === undefined && !mutating)
      throw new TodoistError("The response was empty or not JSON.");
    return { data: parsed.value, truncated: response.truncated || (!parsed.complete && !mutating) };
  }

  /** A list; a row the host cut in half is dropped, never guessed. */
  private async rows<T>(path: string, make: (raw: unknown) => T | undefined): Promise<Page<T>> {
    const { data, truncated } = await this.call("GET", path);
    const raw = list(data);
    return {
      items: (truncated ? raw.slice(0, -1) : raw).flatMap((one) => make(one) ?? []),
      truncated,
    };
  }
  private check(id: string, what: string) {
    if (!ID.test(id)) throw new TodoistError(`“${id}” is not a ${what} id.`);
  }

  /** The active tasks of a source: Today (with overdue), Upcoming, one project or one label. */
  tasks(source: Source): Promise<Page<Task>> {
    const query =
      source.kind === "today"
        ? `filter=${enc(TODAY)}`
        : source.kind === "upcoming"
          ? `filter=${enc(upcoming(this.days))}`
          : source.kind === "project"
            ? `project_id=${enc(source.project.id)}`
            : `label=${enc(source.label.name)}`;
    return this.rows(`/tasks?${query}`, task);
  }
  async task(id: string): Promise<{ found: Task; truncated: boolean }> {
    this.check(id, "task");
    const { data, truncated } = await this.call("GET", `/tasks/${id}`);
    const found = task(data);
    if (!found) throw new TodoistError(`No task ${id}.`, "none", 404);
    return { found, truncated };
  }
  projects(): Promise<Page<Project>> {
    return this.rows("/projects", project);
  }
  async project(id: string): Promise<Project> {
    this.check(id, "project");
    const found = project((await this.call("GET", `/projects/${id}`)).data);
    if (!found) throw new TodoistError(`No project ${id}.`, "none", 404);
    return found;
  }
  labels(): Promise<Page<Label>> {
    return this.rows("/labels", label);
  }
  /** The newest `limit` comments, oldest first; `more` says earlier ones exist. */
  async comments(
    id: string,
    limit: number,
  ): Promise<{ items: Comment[]; more: boolean; truncated: boolean }> {
    this.check(id, "task");
    const found = await this.rows(`/comments?task_id=${enc(id)}`, comment);
    return {
      items: found.items.slice(-limit),
      more: found.items.length > limit,
      truncated: found.truncated,
    };
  }

  /** Completes a task (a 204 with no body). */
  async close(id: string): Promise<void> {
    this.check(id, "task");
    await this.call("POST", `/tasks/${id}/close`, undefined, true);
  }
  async reopen(id: string): Promise<void> {
    this.check(id, "task");
    await this.call("POST", `/tasks/${id}/reopen`, undefined, true);
  }
  /** Changes a task by the exact fields the card showed; returns the task Todoist reports. */
  async update(id: string, body: Readonly<Record<string, unknown>>): Promise<Task | undefined> {
    this.check(id, "task");
    return task((await this.call("POST", `/tasks/${id}`, body, true)).data);
  }
  /** Creates a task from the exact body the card showed; returns the new task. */
  async create(body: Readonly<Record<string, unknown>>): Promise<Task | undefined> {
    return task((await this.call("POST", "/tasks", body, true)).data);
  }
  async addComment(id: string, content: string): Promise<string> {
    this.check(id, "task");
    const { data } = await this.call("POST", "/comments", { task_id: id, content }, true);
    return text(record(data)["id"]);
  }
}

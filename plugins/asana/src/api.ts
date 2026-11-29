import { GID } from "./config.ts";
import { parseLenient } from "./lenient.ts";
import {
  comment,
  list,
  project,
  record,
  task,
  text,
  workspace,
  type Project,
  type Story,
  type Task,
  type Workspace,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PUT";
  /** Path and query below the API root, `/tasks?...`. */
  readonly path: string;
  /** The JSON body as text; empty for a GET. */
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
export class AsanaError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Asana refused the token; it is missing, wrong or revoked (store a personal access token with the bearer scheme in the HTTP API connection).",
  402: "This needs a paid Asana plan.",
  403: "The token may not do this.",
  404: "Not found, or the token cannot see it.",
  429: "Asana's rate limit was reached; wait a minute.",
};

/** One page of a list: Asana's `next_page.offset` is the token that asks for the next one. */
export interface Page<T> {
  readonly items: T[];
  /** The offset token of the next page; "" on the last. */
  readonly next: string;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** The fields a list asks for: Asana returns only ids unless told, and a small answer keeps under the 16 KiB cap. */
const TASK_FIELDS = "name,completed,due_on,assignee.name,projects.name,num_subtasks";
const DETAIL_FIELDS = `${TASK_FIELDS},notes,permalink_url,parent.name,created_at`;
/** Offset tokens are opaque URL-safe text; anything else is not one Asana issued. */
export const OFFSET = /^[\w.~=-]{1,1024}$/u;
/** Stories are oldest first and mostly system events: read up to this many pages to reach the newest comments. */
const STORY_PAGES = 3;
const STORY_PAGE = 50;

export class Asana {
  constructor(
    private readonly http: Transport,
    /** The workspace gid from the settings; "" takes the account's first. */
    private readonly chosen = "",
    /** Shared by the calls of one configuration, so the account is asked once. */
    private readonly memo: { space?: Promise<Workspace> | undefined } = {},
  ) {}

  /** The answer's JSON and whether the host cut it short. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: unknown; next: string; truncated: boolean }> {
    const response = await this.http({
      method,
      path,
      body: payload === undefined ? "" : JSON.stringify(payload),
      mutating,
    });
    if (response.withheld && !mutating)
      throw new AsanaError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    const ok = response.status >= 200 && response.status < 300;
    // A destination that withholds credentialed bodies still reports the status of a write.
    if (response.withheld && ok) return { data: {}, next: "", truncated: false };
    let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
    try {
      parsed = parseLenient(response.body);
    } catch {
      // handled below
    }
    if (!ok) {
      const said = list(record(parsed.value)["errors"])
        .map((one) => text(record(one)["message"]))
        .filter(Boolean);
      throw new AsanaError(
        [`HTTP ${response.status}`, said.join("; "), STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": ")
          .slice(0, 600),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    // A write the server accepted is done even if its answer was cut.
    if (parsed.value === undefined && !mutating)
      throw new AsanaError("The response was empty or not JSON.");
    const body = record(parsed.value);
    const next = text(record(body["next_page"])["offset"]);
    return { data: body["data"], next, truncated: response.truncated || !parsed.complete };
  }

  /** A list; a row the host cut in half is dropped, never guessed. */
  private async rows<T>(path: string, make: (raw: unknown) => T | undefined): Promise<Page<T>> {
    const { data, next, truncated } = await this.call("GET", path);
    const raw = list(data);
    return {
      items: (truncated ? raw.slice(0, -1) : raw).flatMap((one) => make(one) ?? []),
      next,
      truncated,
    };
  }
  /** The `limit` and `offset` query text of a list request; a malformed offset is refused before any request. */
  private paged(limit: number, offset: string): string {
    if (offset !== "" && !OFFSET.test(offset))
      throw new AsanaError("offset is not a token Asana gave.");
    return `limit=${limit}${offset === "" ? "" : `&offset=${encodeURIComponent(offset)}`}`;
  }
  private check(gid: string, what: string) {
    if (!GID.test(gid)) throw new AsanaError(`“${gid}” is not a ${what} id (digits only).`);
  }

  /** The workspace tasks and projects are read in: the chosen one, else the account's first. */
  workspace(): Promise<Workspace> {
    this.memo.space ??= this.findWorkspace().catch((error: unknown) => {
      this.memo.space = undefined;
      throw error;
    });
    return this.memo.space;
  }
  private async findWorkspace(): Promise<Workspace> {
    if (this.chosen !== "") return { gid: this.chosen, name: "" };
    const { data } = await this.call("GET", "/users/me?opt_fields=workspaces.name");
    const first = list(record(data)["workspaces"])
      .flatMap((one) => workspace(one) ?? [])
      .find((one) => GID.test(one.gid));
    if (!first) throw new AsanaError("The account belongs to no workspace.");
    return first;
  }

  /** My incomplete tasks. */
  async myTasks(limit: number, offset: string): Promise<Page<Task>> {
    const paging = this.paged(limit, offset);
    const { gid } = await this.workspace();
    return this.rows(
      `/tasks?assignee=me&workspace=${gid}&completed_since=now&opt_fields=${TASK_FIELDS}&${paging}`,
      task,
    );
  }
  /** The workspace's active projects. */
  async projects(limit: number, offset: string): Promise<Page<Project>> {
    const paging = this.paged(limit, offset);
    const { gid } = await this.workspace();
    return this.rows(
      `/projects?workspace=${gid}&archived=false&opt_fields=name,owner.name,color,archived&${paging}`,
      project,
    );
  }
  /** A project's name, for its panel header. */
  async projectNamed(gid: string): Promise<Project> {
    this.check(gid, "project");
    const { data } = await this.call(
      "GET",
      `/projects/${gid}?opt_fields=name,owner.name,color,archived`,
    );
    const found = project(data);
    if (!found) throw new AsanaError(`No project ${gid}.`);
    return found;
  }
  /** A project's incomplete tasks. */
  projectTasks(gid: string, limit: number, offset: string): Promise<Page<Task>> {
    this.check(gid, "project");
    return this.rows(
      `/projects/${gid}/tasks?completed_since=now&opt_fields=${TASK_FIELDS}&${this.paged(limit, offset)}`,
      task,
    );
  }
  async task(gid: string): Promise<{ found: Task; truncated: boolean }> {
    this.check(gid, "task");
    const { data, truncated } = await this.call("GET", `/tasks/${gid}?opt_fields=${DETAIL_FIELDS}`);
    const found = task(data);
    if (!found) throw new AsanaError(`No task ${gid}.`);
    return { found, truncated };
  }
  subtasks(gid: string, limit: number): Promise<Page<Task>> {
    this.check(gid, "task");
    return this.rows(
      `/tasks/${gid}/subtasks?opt_fields=name,completed,due_on,assignee.name&${this.paged(limit, "")}`,
      task,
    );
  }
  /** The newest `limit` comments, oldest first; `more` says earlier ones exist or the feed was not read to its end. */
  async comments(
    gid: string,
    limit: number,
  ): Promise<{ items: Story[]; more: boolean; truncated: boolean }> {
    this.check(gid, "task");
    const all: Story[] = [];
    let offset = "";
    let truncated = false;
    for (let page = 0; page < STORY_PAGES; page++) {
      const found = await this.rows(
        `/tasks/${gid}/stories?opt_fields=created_at,created_by.name,resource_subtype,text&${this.paged(STORY_PAGE, offset)}`,
        comment,
      );
      all.push(...found.items);
      truncated ||= found.truncated;
      offset = found.next;
      if (offset === "") break;
    }
    return { items: all.slice(-limit), more: all.length > limit || offset !== "", truncated };
  }

  /** Completes or reopens a task; returns the state Asana reports. */
  async setDone(gid: string, completed: boolean): Promise<boolean> {
    this.check(gid, "task");
    const { data } = await this.call("PUT", `/tasks/${gid}`, { data: { completed } }, true);
    return task(data)?.done ?? completed;
  }
  /** Adds a comment to a task; returns the new story's gid. */
  async addComment(gid: string, body: string): Promise<string> {
    this.check(gid, "task");
    const { data } = await this.call(
      "POST",
      `/tasks/${gid}/stories`,
      { data: { text: body } },
      true,
    );
    return text(record(data)["gid"]);
  }
  /** Creates a task from the exact `data` the card showed; returns the new task. */
  async create(data: Readonly<Record<string, unknown>>): Promise<Task | undefined> {
    const made = await this.call("POST", "/tasks", { data }, true);
    return task(made.data);
  }
}

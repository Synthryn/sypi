import { NUM, TASK_ID } from "./config.ts";
import { parseLenient } from "./lenient.ts";
import {
  comment,
  list,
  listRef,
  me,
  record,
  space,
  statuses,
  task,
  team,
  text,
  type Clock,
  type ListRef,
  type Me,
  type Space,
  type Status,
  type Story,
  type Task,
  type Team,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PUT";
  /** Path and query below the API root, `/list/1/task?page=0`. */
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
export class ClickUpError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "ClickUp refused the token; it is missing, wrong or revoked (store a personal API token with the plain scheme in the HTTP API connection).",
  403: "The token may not do this.",
  404: "Not found, or the token cannot see it.",
  429: "ClickUp's rate limit was reached; wait a minute.",
};

/** One page of tasks: ClickUp pages by number, 100 to a page, and says on the last. */
export interface Page<T> {
  readonly items: T[];
  readonly page: number;
  /** False when another page may exist (also when the cut answer lost the flag). */
  readonly last: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** Memo shared by the calls of one configuration, so the account is asked once. */
export interface Memo {
  me?: Promise<Me> | undefined;
  team?: Promise<Team> | undefined;
}
const COMMENTS = 50;

export class ClickUp {
  constructor(
    private readonly http: Transport,
    /** The workspace id from the settings; "" takes the account's first. */
    private readonly chosen = "",
    private readonly memo: Memo = {},
    private readonly now: () => number = Date.now,
  ) {}

  /** The answer's JSON object and whether the host cut it short. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: Record<string, unknown>; truncated: boolean }> {
    const response = await this.http({
      method,
      path,
      body: payload === undefined ? "" : JSON.stringify(payload),
      mutating,
    });
    if (response.withheld && !mutating)
      throw new ClickUpError(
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
      const said = text(record(parsed.value)["err"]);
      throw new ClickUpError(
        [`HTTP ${response.status}`, said, STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": ")
          .slice(0, 600),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    // A write the server accepted is done even if its answer was cut.
    if (parsed.value === undefined && !mutating)
      throw new ClickUpError("The response was empty or not JSON.");
    return { data: record(parsed.value), truncated: response.truncated || !parsed.complete };
  }

  private static check(id: string, what: string, pattern = NUM) {
    if (!pattern.test(id)) throw new ClickUpError(`“${id}” is not a ${what} id.`);
  }
  /** A row the host cut in half is dropped, never guessed. */
  private static rows<T>(raw: unknown, truncated: boolean, make: (one: unknown) => T | undefined) {
    const all = list(raw);
    return (truncated ? all.slice(0, -1) : all).flatMap((one) => make(one) ?? []);
  }

  /** The account: who "me" is and the zone due dates are read in. */
  me(): Promise<Me> {
    this.memo.me ??= this.call("GET", "/user")
      .then(({ data }) => {
        const found = me(data);
        if (!found) throw new ClickUpError("ClickUp did not say who the token belongs to.");
        return found;
      })
      .catch((error: unknown) => {
        this.memo.me = undefined;
        throw error;
      });
    return this.memo.me;
  }
  /** The workspace My tasks and the tools read: the chosen one, else the account's first. */
  team(): Promise<Team> {
    if (this.chosen !== "") return Promise.resolve({ id: this.chosen, name: "" });
    this.memo.team ??= this.teams()
      .then((all) => {
        const first = all[0];
        if (!first) throw new ClickUpError("The account belongs to no workspace.");
        return first;
      })
      .catch((error: unknown) => {
        this.memo.team = undefined;
        throw error;
      });
    return this.memo.team;
  }
  private async clock(): Promise<Clock> {
    return { zone: (await this.me()).zone, now: this.now() };
  }

  async teams(): Promise<Team[]> {
    const { data, truncated } = await this.call("GET", "/team");
    return ClickUp.rows(data["teams"], truncated, team);
  }
  async spaces(teamId: string): Promise<Space[]> {
    ClickUp.check(teamId, "workspace");
    const { data, truncated } = await this.call("GET", `/team/${teamId}/space?archived=false`);
    return ClickUp.rows(data["spaces"], truncated, space);
  }
  /** A space's lists: the folderless ones first, then each folder's, tagged with the folder. */
  async lists(spaceId: string): Promise<ListRef[]> {
    ClickUp.check(spaceId, "space");
    const [loose, folders] = await Promise.all([
      this.call("GET", `/space/${spaceId}/list?archived=false`),
      this.call("GET", `/space/${spaceId}/folder?archived=false`),
    ]);
    return [
      ...ClickUp.rows(loose.data["lists"], loose.truncated, (one) => listRef(one)),
      ...ClickUp.rows(folders.data["folders"], folders.truncated, (one) => one).flatMap((folder) =>
        list(record(folder)["lists"]).flatMap(
          (one) => listRef(one, text(record(folder)["name"]) || "Folder") ?? [],
        ),
      ),
    ];
  }
  /** A list's name and workflow statuses. */
  async listNamed(id: string): Promise<{ found: ListRef; statuses: Status[] }> {
    ClickUp.check(id, "list");
    const { data } = await this.call("GET", `/list/${id}`);
    const found = listRef(data);
    if (!found) throw new ClickUpError(`No list ${id}.`);
    return { found, statuses: statuses(data) };
  }

  private async tasks(path: string, page: number): Promise<Page<Task>> {
    if (!Number.isSafeInteger(page) || page < 0 || page > 10_000)
      throw new ClickUpError("page is a whole number from 0.");
    const clock = await this.clock();
    const { data, truncated } = await this.call(
      "GET",
      `${path}${path.includes("?") ? "&" : "?"}page=${page}`,
    );
    return {
      items: ClickUp.rows(data["tasks"], truncated, (one) => task(one, clock, false)),
      page,
      last: data["last_page"] === true,
      truncated,
    };
  }
  /** My open tasks in the workspace, soonest due first. */
  async myTasks(page: number): Promise<Page<Task>> {
    const [{ id: teamId }, { id }] = await Promise.all([this.team(), this.me()]);
    return this.tasks(
      `/team/${teamId}/task?assignees%5B%5D=${id}&include_closed=false&subtasks=true&order_by=due_date`,
      page,
    );
  }
  /** A list's open tasks, soonest due first. */
  listTasks(listId: string, page: number): Promise<Page<Task>> {
    ClickUp.check(listId, "list");
    return this.tasks(`/list/${listId}/task?include_closed=false&order_by=due_date`, page);
  }
  async task(id: string): Promise<{ found: Task; truncated: boolean }> {
    ClickUp.check(id, "task", TASK_ID);
    const clock = await this.clock();
    const { data, truncated } = await this.call("GET", `/task/${id}?include_subtasks=true`);
    const found = task(data, clock);
    if (!found) throw new ClickUpError(`No task ${id}.`);
    return { found, truncated };
  }
  /** The newest `limit` comments, oldest first; `more` says earlier ones exist. */
  async comments(
    id: string,
    limit: number,
  ): Promise<{ items: Story[]; more: boolean; truncated: boolean }> {
    ClickUp.check(id, "task", TASK_ID);
    const { data, truncated } = await this.call("GET", `/task/${id}/comment`);
    const all = ClickUp.rows(data["comments"], truncated, comment)
      .toSorted((a, b) => a.when - b.when)
      .slice(-COMMENTS);
    return { items: all.slice(-limit), more: all.length > limit, truncated };
  }

  /** Sets a status by name; returns the status ClickUp reports. */
  async setStatus(id: string, status: string): Promise<string> {
    ClickUp.check(id, "task", TASK_ID);
    const { data } = await this.call("PUT", `/task/${id}`, { status }, true);
    return text(record(data["status"])["status"]) || status;
  }
  /** Sets or clears (`body.due_date` null) the due date, from the exact body the card showed. */
  async setDue(id: string, body: Readonly<Record<string, unknown>>): Promise<void> {
    ClickUp.check(id, "task", TASK_ID);
    await this.call("PUT", `/task/${id}`, body, true);
  }
  /** Adds a comment to a task; returns the new comment's id. */
  async addComment(id: string, body: Readonly<Record<string, unknown>>): Promise<string> {
    ClickUp.check(id, "task", TASK_ID);
    const { data } = await this.call("POST", `/task/${id}/comment`, body, true);
    return String(data["id"] ?? "");
  }
  /** Creates a task in a list from the exact body the card showed; returns its id. */
  async create(listId: string, body: Readonly<Record<string, unknown>>): Promise<string> {
    ClickUp.check(listId, "list");
    const { data } = await this.call("POST", `/list/${listId}/task`, body, true);
    return String(data["id"] ?? "");
  }
}

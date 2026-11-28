import { parseLenient } from "./lenient.ts";
import {
  comment,
  cycle,
  item,
  label,
  list,
  member,
  person,
  planeModule,
  project,
  record,
  rows,
  state,
  text,
  type Comment,
  type Cycle,
  type Item,
  type Label,
  type Mod,
  type Person,
  type Project,
  type State,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PATCH";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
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
export class PlaneError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Plane refused the request as unauthenticated; the API key is missing, wrong or expired.",
  403: "Plane denied access; the API key's user lacks permission for this.",
  404: "Not found: the workspace, project or item does not exist or is not visible to this key.",
  429: "Plane's rate limit (60 requests a minute) was reached; wait a minute.",
};

export interface Page<T> {
  readonly items: T[];
  /** Cursor of the next page, when Plane says there is one. */
  readonly next: string | undefined;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
type Query = Record<string, string | number | undefined>;

/** The item fields a list needs; descriptions are left out to fit the host's response cap. */
const ITEM_FIELDS =
  "id,name,sequence_id,priority,state,assignees,labels,project,target_date,updated_at";
const ITEM_EXPAND = "state,assignees,labels";
const PRIORITIES = ["none", "urgent", "high", "medium", "low"];

export class Plane {
  private readonly memo = new Map<string, Promise<unknown>>();
  constructor(
    private readonly baseUrl: string,
    readonly workspace: string,
    private readonly http: Transport,
  ) {}

  private root(path: string): string {
    return `${this.baseUrl}/api/v1${path}`;
  }
  private space(rest: string): string {
    return this.root(`/workspaces/${encodeURIComponent(this.workspace)}${rest}`);
  }
  /** `/projects/<id>` plus `rest`, as an API URL. */
  projectUrl(projectId: string, rest: string): string {
    return this.space(`/projects/${encodeURIComponent(projectId)}${rest}`);
  }
  private withQuery(url: string, query: Query): string {
    const out = new URL(url);
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) out.searchParams.set(key, String(value));
    return out.href;
  }
  private checked(response: HttpResponse, mutating = false): HttpResponse {
    if (response.withheld)
      throw new PlaneError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    if (response.status < 200 || response.status >= 300) {
      const body = record(safeJson(response.body));
      const message = text(body["error"]) || text(body["detail"]) || text(body["message"]);
      throw new PlaneError(
        [`HTTP ${response.status}`, message, STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": "),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    return response;
  }
  private async json(url: string): Promise<{ value: unknown; truncated: boolean }> {
    const response = this.checked(
      await this.http({ method: "GET", url, headers: { Accept: "application/json" }, body: "" }),
    );
    let parsed;
    try {
      parsed = parseLenient(response.body);
    } catch {
      throw new PlaneError("The response was not valid JSON.");
    }
    if (parsed.value === undefined) throw new PlaneError("The response was empty or cut short.");
    return { value: parsed.value, truncated: response.truncated || !parsed.complete };
  }
  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let found = this.memo.get(key) as Promise<T> | undefined;
    if (!found) {
      found = load();
      this.memo.set(key, found);
      // A failure is not cached: the next call asks again.
      found.catch(() => this.memo.delete(key));
    }
    return found;
  }
  private async page<T>(url: string, map: (value: unknown) => T): Promise<Page<T>> {
    const { value, truncated } = await this.json(url);
    const raw = record(value);
    const next = raw["next_page_results"] === true ? text(raw["next_cursor"]) : "";
    return { items: rows(value).map(map), next: next || undefined, truncated };
  }

  projects(): Promise<Project[]> {
    return this.once(
      "projects",
      async () =>
        (await this.page(this.withQuery(this.space("/projects/"), { per_page: 100 }), project))
          .items,
    );
  }
  /** The key's own user, for "me". */
  me(): Promise<Person> {
    return this.once("me", async () => person((await this.json(this.root("/users/me/"))).value));
  }
  states(projectId: string): Promise<State[]> {
    return this.once(`states:${projectId}`, async () =>
      (
        await this.page(
          this.withQuery(this.projectUrl(projectId, "/states/"), { per_page: 100 }),
          state,
        )
      ).items.toSorted((a, b) => a.sequence - b.sequence),
    );
  }
  labels(projectId: string): Promise<Label[]> {
    return this.once(
      `labels:${projectId}`,
      async () =>
        (
          await this.page(
            this.withQuery(this.projectUrl(projectId, "/labels/"), { per_page: 100 }),
            label,
          )
        ).items,
    );
  }
  members(projectId: string): Promise<Person[]> {
    return this.once(`members:${projectId}`, async () => {
      const { value } = await this.json(this.projectUrl(projectId, "/project-members/"));
      return rows(value).map(member);
    });
  }
  cycles(projectId: string, view: string | undefined): Promise<Page<Cycle>> {
    return this.page(
      this.withQuery(this.projectUrl(projectId, "/cycles/"), { per_page: 50, cycle_view: view }),
      cycle,
    );
  }
  modules(projectId: string): Promise<Page<Mod>> {
    return this.page(
      this.withQuery(this.projectUrl(projectId, "/modules/"), { per_page: 50 }),
      planeModule,
    );
  }
  /** Ids of the work items in a cycle or module. */
  async membersOf(projectId: string, kind: "cycle" | "module", id: string) {
    const rest = kind === "cycle" ? `/cycles/${id}/cycle-issues/` : `/modules/${id}/module-issues/`;
    const found = await this.page(
      this.withQuery(this.projectUrl(projectId, rest), { per_page: 100 }),
      (row) => text(record(row)["issue"]) || text(record(row)["id"]),
    );
    return {
      ids: new Set(found.items.filter((entry) => entry !== "")),
      truncated: found.truncated,
    };
  }
  workItems(projectId: string, perPage: number, cursor?: string): Promise<Page<Item>> {
    return this.page(
      this.withQuery(this.projectUrl(projectId, "/work-items/"), {
        per_page: perPage,
        cursor,
        order_by: "-updated_at",
        expand: ITEM_EXPAND,
        fields: ITEM_FIELDS,
      }),
      item,
    );
  }
  async search(query: string, projectId: string | undefined, limit: number) {
    const { value, truncated } = await this.json(
      this.withQuery(this.space("/work-items/search/"), {
        search: query,
        limit,
        project_id: projectId,
      }),
    );
    const found = list(record(value)["issues"]).map((entry) => {
      const raw = record(entry);
      return {
        identifier: `${text(raw["project__identifier"])}-${Number(raw["sequence_id"]) || 0}`,
        title: text(raw["name"]),
      };
    });
    return { items: found, truncated };
  }
  /** One item by PROJ-123, with its description. */
  async itemByIdentifier(identifier: string): Promise<{ item: Item; truncated: boolean }> {
    const { value, truncated } = await this.json(
      this.withQuery(this.space(`/work-items/${encodeURIComponent(identifier)}/`), {
        expand: ITEM_EXPAND,
      }),
    );
    const found = item(value);
    if (found.id === "") throw new PlaneError(`Work item ${identifier} was not found.`);
    return { item: found, truncated };
  }
  async comments(projectId: string, itemId: string, perPage: number): Promise<Page<Comment>> {
    return this.page(
      this.withQuery(
        this.projectUrl(projectId, `/work-items/${encodeURIComponent(itemId)}/comments/`),
        {
          per_page: perPage,
          order_by: "-created_at",
          expand: "actor",
        },
      ),
      comment,
    );
  }

  /** The project a call means: an id, an identifier (PROJ) or a name, case-insensitively. */
  async resolveProject(ref: string): Promise<Project> {
    const all = await this.projects();
    const wanted = ref.trim().toLowerCase();
    const found = all.find(
      (entry) =>
        entry.id === ref.trim() ||
        entry.identifier.toLowerCase() === wanted ||
        entry.name.toLowerCase() === wanted,
    );
    if (!found)
      throw new PlaneError(
        `No project “${ref}”. Projects: ${all.map((entry) => `${entry.identifier} (${entry.name})`).join(", ") || "none visible"}.`,
      );
    return found;
  }
  /** A state by name or, failing that, by group (the first of that group). */
  async resolveState(projectId: string, ref: string): Promise<State> {
    const all = await this.states(projectId);
    const wanted = ref.trim().toLowerCase();
    const found =
      all.find((entry) => entry.id === ref.trim() || entry.name.toLowerCase() === wanted) ??
      all.find((entry) => entry.group.toLowerCase() === wanted);
    if (!found)
      throw new PlaneError(
        `No state “${ref}”. States: ${all.map((entry) => entry.name).join(", ")}.`,
      );
    return found;
  }
  async resolveLabels(projectId: string, refs: readonly string[]): Promise<Label[]> {
    const all = await this.labels(projectId);
    return refs.map((ref) => {
      const found = all.find(
        (entry) => entry.id === ref || entry.name.toLowerCase() === ref.trim().toLowerCase(),
      );
      if (!found)
        throw new PlaneError(
          `No label “${ref}”. Labels: ${all.map((entry) => entry.name).join(", ")}.`,
        );
      return found;
    });
  }
  async resolveAssignees(projectId: string, refs: readonly string[]): Promise<Person[]> {
    const me = refs.some((ref) => ref.trim().toLowerCase() === "me") ? await this.me() : undefined;
    const all = refs.some((ref) => ref.trim().toLowerCase() !== "me")
      ? await this.members(projectId)
      : [];
    return refs.map((ref) => {
      const wanted = ref.trim().toLowerCase();
      const found =
        wanted === "me"
          ? me
          : all.find(
              (entry) =>
                entry.id === ref ||
                entry.email.toLowerCase() === wanted ||
                entry.name.toLowerCase() === wanted,
            );
      if (!found)
        throw new PlaneError(
          `No member “${ref}” in this project. Members: ${all.map((entry) => entry.name || entry.email).join(", ")}.`,
        );
      return found;
    });
  }
  /** Fills in the state name and group (and label names) a response gave only as ids. */
  async complete(found: Item): Promise<Item> {
    if (found.project === "") return found;
    const needState = found.state.id !== "" && found.state.name === "";
    const needLabels = found.labels.some((entry) => entry.name === "");
    const needPeople = found.assignees.some((entry) => entry.name === "" && entry.email === "");
    const [states, labels, members] = await Promise.all([
      needState ? this.states(found.project).catch(() => []) : [],
      needLabels ? this.labels(found.project).catch(() => []) : [],
      needPeople ? this.members(found.project).catch(() => []) : [],
    ]);
    const known = states.find((entry) => entry.id === found.state.id);
    return {
      ...found,
      state: known ? { id: known.id, name: known.name, group: known.group } : found.state,
      labels: found.labels.map(
        (entry) => (entry.name === "" ? labels.find((l) => l.id === entry.id) : undefined) ?? entry,
      ),
      assignees: found.assignees.map(
        (entry) =>
          (entry.name === "" && entry.email === ""
            ? members.find((m) => m.id === entry.id)
            : undefined) ?? entry,
      ),
    };
  }

  /** Sends JSON to an already-approved URL; returns the parsed answer. */
  async write(method: "POST" | "PATCH", url: string, payload: Record<string, unknown>) {
    const response = await this.http({
      method,
      url,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    // A destination that withholds credentialed bodies still reports the status.
    const checked = this.checked(
      response.withheld ? { status: response.status, body: "", truncated: false } : response,
      true,
    );
    return { status: checked.status, body: record(safeJson(checked.body)) };
  }
}

export { PRIORITIES };
function safeJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

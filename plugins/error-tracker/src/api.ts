import { parseLenient } from "./lenient.ts";
import {
  event,
  issue,
  list,
  project,
  record,
  text,
  type Event,
  type Issue,
  type Project,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "PUT";
  readonly url: string;
  /** JSON text of a write. */
  readonly body?: string;
}
export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly truncated: boolean;
  /** Set when the host withheld the body (credentialed destination, redirect, encoding). */
  readonly withheld?: string;
}
export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

/** `effects` is "none" unless a write may already have been delivered when it failed. */
export class TrackerError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "The service refused the request as unauthenticated; the auth token is missing, wrong or expired.",
  403: "The service denied access; the token lacks the scope for this (reading needs event:read and project:read, changing an issue needs event:write).",
  404: "Not found: check the organization and the address of the service.",
  429: "The service's rate limit was reached; wait a minute.",
};

export interface Page<T> {
  readonly items: T[];
  /** The service says there are more than were fetched (its `Link` header offers a next page). */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
export interface IssueFilter {
  readonly projects: readonly Project[];
  readonly environment: string;
  readonly query: string;
  readonly sort: string;
  readonly statsPeriod: string;
  readonly limit: number;
}
type Query = Record<string, string | readonly string[]>;
const NEXT = /<[^>]*>;\s*rel="next";\s*results="true"/iu;

/** The rows of a list that was cut short: the last one may be only partly read, so it is left out. */
const whole = (rows: unknown[], cut: boolean) => (cut ? rows.slice(0, -1) : rows);

export class Tracker {
  private readonly memo = new Map<string, Promise<unknown>>();
  /**
   * @param root the API root, such as https://errors.example.org/api/0
   * @param organization the slug to use, or "" for the only organization the token can see
   */
  constructor(
    private readonly http: Transport,
    private readonly root: string,
    private readonly organization: string,
  ) {}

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

  private url(path: string, query: Query = {}): string {
    const out = new URL(`${this.root}${path}`);
    for (const [key, value] of Object.entries(query))
      for (const each of typeof value === "string" ? [value] : value)
        out.searchParams.append(key, each);
    return out.href;
  }

  /** Runs one request; returns its JSON, whether the response was cut short and whether a next page exists. */
  private async call(
    request: HttpRequest,
    write: boolean,
  ): Promise<{ value: unknown; truncated: boolean; more: boolean; cut: boolean }> {
    const response = await this.http(request);
    if (response.withheld && !write)
      throw new TrackerError(
        `The host withheld the response body (${response.withheld}); ${response.withheld === "response-body-limit" ? "it was over the destination's response cap: ask for fewer rows (limit, panelFetch) or raise the cap" : "the destination must allow credentialed response bodies"}.`,
      );
    // A destination that withholds credentialed bodies still reports the status of a write.
    if (response.withheld && response.status >= 200 && response.status < 300)
      return { value: {}, truncated: false, more: false, cut: false };
    let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
    try {
      parsed = parseLenient(response.body);
    } catch {
      // handled below
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = text(record(parsed.value)["detail"]);
      throw new TrackerError(
        [`HTTP ${response.status}`, detail, STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": "),
        // A server error may still have applied the write; a client error did not.
        write && response.status >= 500 ? "unknown" : "none",
      );
    }
    if (parsed.value === undefined) throw new TrackerError("The response was empty or not JSON.");
    return {
      value: parsed.value,
      truncated: response.truncated || !parsed.complete,
      cut: !parsed.complete,
      more: NEXT.test(response.headers["link"] ?? ""),
    };
  }
  private get(path: string, query?: Query) {
    return this.call({ method: "GET", url: this.url(path, query) }, false);
  }

  /** The organization slug: the configured one, else the only one the token can see. */
  org(): Promise<string> {
    if (this.organization !== "") return Promise.resolve(this.organization);
    return this.once("org", async () => {
      const found = list((await this.get("/organizations/")).value).map((entry) =>
        text(record(entry)["slug"]),
      );
      const only = found.length === 1 ? found[0] : undefined;
      if (!only)
        throw new TrackerError(
          `Set organization in the package settings: ${found.join(", ") || "the token sees none"}.`,
        );
      return only;
    });
  }
  private async path(rest: string): Promise<string> {
    return `/organizations/${encodeURIComponent(await this.org())}${rest}`;
  }

  projects(): Promise<Project[]> {
    return this.once("projects", async () =>
      list((await this.get(await this.path("/projects/"))).value)
        .map(project)
        .filter((entry) => entry.slug !== ""),
    );
  }
  /** The project a call means: slug, name or id, case-insensitively. */
  async resolveProject(ref: string): Promise<Project> {
    const all = await this.projects();
    const wanted = ref.trim().toLowerCase();
    const found = all.find(
      (entry) =>
        entry.id === ref.trim() ||
        entry.slug.toLowerCase() === wanted ||
        entry.name.toLowerCase() === wanted,
    );
    if (!found)
      throw new TrackerError(
        `No project “${ref}”. Projects: ${all.map((entry) => entry.slug).join(", ") || "none visible"}.`,
      );
    return found;
  }

  async issues(filter: IssueFilter): Promise<Page<Issue>> {
    const query: Query = {
      query: filter.query,
      sort: filter.sort,
      limit: String(filter.limit),
      collapse: "stats",
      ...(filter.projects.length > 0 ? { project: filter.projects.map((entry) => entry.id) } : {}),
      ...(filter.environment === "" ? {} : { environment: filter.environment }),
      ...(filter.statsPeriod === "" ? {} : { statsPeriod: filter.statsPeriod }),
    };
    const { value, truncated, more, cut } = await this.get(await this.path("/issues/"), query);
    return {
      items: whole(list(value), cut)
        .map(issue)
        .filter((entry) => entry.id !== ""),
      more,
      truncated,
    };
  }

  /** The numeric id of an issue named by its id or its short id (PROJECT-1A). */
  private async groupId(ref: string): Promise<string> {
    if (/^\d+$/u.test(ref)) return ref;
    const found = text(
      record((await this.get(await this.path(`/shortids/${encodeURIComponent(ref)}/`))).value)[
        "groupId"
      ],
    );
    if (found === "") throw new TrackerError(`Issue ${ref} was not found.`);
    return found;
  }
  /** One issue by id or short id. */
  async issue(ref: string): Promise<{ issue: Issue; truncated: boolean }> {
    const id = await this.groupId(ref.trim());
    const { value, truncated } = await this.get(await this.path(`/issues/${id}/`));
    const found = issue(value);
    if (found.id === "") throw new TrackerError(`Issue ${ref} was not found.`);
    return { issue: found, truncated };
  }
  /** The issue's newest event, with its stack trace. */
  async latest(
    id: string,
    environment: string,
  ): Promise<{ event: Event; truncated: boolean } | undefined> {
    try {
      const { value, truncated } = await this.get(
        await this.path(`/issues/${id}/events/latest/`),
        environment === "" ? {} : { environment },
      );
      return { event: event(value), truncated };
    } catch (error) {
      // An issue whose events were all dropped has no newest one.
      if (error instanceof TrackerError && error.message.startsWith("HTTP 404")) return undefined;
      throw error;
    }
  }
  async events(id: string, environment: string, limit: number): Promise<Page<Event>> {
    const { value, truncated, more, cut } = await this.get(
      await this.path(`/issues/${id}/events/`),
      {
        limit: String(limit),
        ...(environment === "" ? {} : { environment }),
      },
    );
    return { items: whole(list(value), cut).map(event), more, truncated };
  }

  /** Sends a change to the already-approved issue endpoint; returns the updated issue when the host shows it. */
  async update(id: string, body: Record<string, unknown>): Promise<Issue | undefined> {
    const { value } = await this.call(
      {
        method: "PUT",
        url: this.url(await this.path(`/issues/${id}/`)),
        body: JSON.stringify(body),
      },
      true,
    );
    const done = issue(value);
    return done.id === "" ? undefined : done;
  }
}

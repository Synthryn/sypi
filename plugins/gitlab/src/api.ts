import { parseLenient } from "./lenient.ts";
import {
  diff,
  fileDiff,
  item,
  job,
  list,
  note,
  pipeline,
  record,
  text,
  type Diff,
  type FileDiff,
  type Item,
  type Job,
  type Json,
  type Pipeline,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST";
  /** Path and query below the API root, `/projects/...`. */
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
export class GitlabError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
    readonly status = 0,
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "GitLab refused the token; it is missing, wrong or expired (store a personal access token with the Bearer scheme in the HTTP API connection).",
  403: "The token may not do this; reading needs the read_api scope, commenting, retrying and creating merge requests need api.",
  404: "Not found, or the token cannot see it (a private project answers 404 to anyone without access).",
  429: "GitLab's rate limit was reached; wait a minute.",
};

export interface Found<T> {
  readonly items: T[];
  /** More rows exist than were returned. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** The words an issue or merge request's own routes use. */
const ROUTE = { merge_request: "merge_requests", issue: "issues" } as const;

export class Gitlab {
  constructor(private readonly http: Transport) {}

  /** The answer's JSON (an object or a list) and whether the host cut it short. */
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
      throw new GitlabError(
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
      const said = body["message"] ?? body["error"];
      throw new GitlabError(
        [
          `HTTP ${response.status}`,
          typeof said === "string" ? said : said === undefined ? "" : JSON.stringify(said),
          STATUS_HINT[response.status],
        ]
          .filter((part) => part)
          .join(": ")
          .slice(0, 600),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
        response.status,
      );
    }
    // A write the server accepted is done even if its (long) answer was cut.
    if (parsed.value === undefined && !mutating)
      throw new GitlabError("The response was empty or not JSON.");
    const cutShort = response.truncated || !parsed.complete;
    // The last entry of a cut list may be half read: it is dropped, never guessed.
    const data = cutShort && Array.isArray(parsed.value) ? parsed.value.slice(0, -1) : parsed.value;
    return { data, truncated: cutShort };
  }

  /** `/projects/<id or encoded path>`: GitLab takes `group%2Fname` for a project's full path. */
  private root(project: string): string {
    return `/projects/${encodeURIComponent(project)}`;
  }

  /** A list, one row more than asked for, so `more` is known without GitLab's paging headers. */
  private async rows<T>(
    project: string,
    suffix: string,
    limit: number,
    make: (raw: unknown) => T | undefined,
  ): Promise<Found<T>> {
    const { data, truncated } = await this.call(
      "GET",
      `${this.root(project)}${suffix}${suffix.includes("?") ? "&" : "?"}per_page=${limit + 1}`,
    );
    const all = list(data).flatMap((raw) => make(raw) ?? []);
    return { items: all.slice(0, limit), more: all.length > limit, truncated };
  }

  /** Merge requests or issues, newest change first. */
  items(
    project: string,
    kind: Item["kind"],
    state: string,
    limit: number,
    narrow: { author?: string | undefined; label?: string | undefined } = {},
  ): Promise<Found<Item>> {
    const by =
      (narrow.author === undefined ? "" : `&author_username=${encodeURIComponent(narrow.author)}`) +
      (narrow.label === undefined ? "" : `&labels=${encodeURIComponent(narrow.label)}`);
    return this.rows(
      project,
      `/${ROUTE[kind]}?state=${state}&order_by=updated_at&sort=desc${by}`,
      limit,
      (raw) => item(kind, raw),
    );
  }
  async item(project: string, kind: Item["kind"], iid: number) {
    const { data, truncated } = await this.call(
      "GET",
      `${this.root(project)}/${ROUTE[kind]}/${iid}`,
    );
    const found = item(kind, data);
    if (!found)
      throw new GitlabError(
        `The answer for ${kind === "issue" ? "#" : "!"}${iid} was cut short before its number.`,
      );
    return { found, truncated };
  }
  /** Lines changed per file; a diff the host cut leaves the later files out, which `truncated` says. */
  diffs(project: string, iid: number, limit: number): Promise<Found<Diff>> {
    return this.rows(project, `/merge_requests/${iid}/diffs`, limit, diff);
  }
  /** Every file's own diff text; GitLab pages at 100, so `more` says when later files are not here. */
  fileDiffs(project: string, iid: number): Promise<Found<FileDiff>> {
    return this.rows(project, `/merge_requests/${iid}/diffs`, 99, fileDiff);
  }
  /** The newest comments, oldest first; GitLab's system notes are left out. */
  async notes(project: string, kind: Item["kind"], iid: number, limit: number) {
    const found = await this.rows(
      project,
      `/${ROUTE[kind]}/${iid}/notes?sort=desc&order_by=created_at`,
      // System notes share the list, so ask for more than will be kept.
      limit * 3,
      note,
    );
    return { items: found.items.slice(0, limit).toReversed(), truncated: found.truncated };
  }

  pipelines(project: string, status: string, limit: number): Promise<Found<Pipeline>> {
    return this.rows(
      project,
      `/pipelines?order_by=id&sort=desc${status ? `&status=${encodeURIComponent(status)}` : ""}`,
      limit,
      pipeline,
    );
  }
  async pipeline(project: string, id: number) {
    const { data } = await this.call("GET", `${this.root(project)}/pipelines/${id}`);
    const found = pipeline(data);
    if (!found) throw new GitlabError(`No pipeline ${id}.`);
    const raw: Json = record(data);
    return {
      found,
      duration: Number(raw["duration"]) || 0,
      by: text(record(raw["user"])["username"]),
    };
  }
  jobs(project: string, id: number, limit: number): Promise<Found<Job>> {
    return this.rows(project, `/pipelines/${id}/jobs`, limit, job);
  }

  /** Adds a comment to a merge request or an issue; returns the new note's id. */
  async comment(project: string, kind: Item["kind"], iid: number, body: string): Promise<number> {
    const { data } = await this.call(
      "POST",
      `${this.root(project)}/${ROUTE[kind]}/${iid}/notes`,
      { body },
      true,
    );
    const id = record(data)["id"];
    return typeof id === "number" ? id : 0;
  }
  /** The branch the project merges into by default. */
  async defaultBranch(project: string): Promise<string> {
    const { data } = await this.call("GET", this.root(project));
    return text(record(data)["default_branch"]);
  }
  /** Whether the project has this branch; a 404 is the answer "no", anything else is an error. */
  async hasBranch(project: string, name: string): Promise<boolean> {
    try {
      await this.call(
        "GET",
        `${this.root(project)}/repository/branches/${encodeURIComponent(name)}`,
      );
      return true;
    } catch (error) {
      if (error instanceof GitlabError && error.status === 404) return false;
      throw error;
    }
  }
  /** Opens a merge request; returns its number and address. */
  async createMergeRequest(
    project: string,
    payload: Record<string, string>,
  ): Promise<{ iid: number; url: string }> {
    const { data } = await this.call("POST", `${this.root(project)}/merge_requests`, payload, true);
    const made = record(data);
    return {
      iid: typeof made["iid"] === "number" ? made["iid"] : 0,
      url: text(made["web_url"]),
    };
  }
  /** Runs a failed job again. */
  async retry(project: string, jobId: number): Promise<Job | undefined> {
    const { data } = await this.call(
      "POST",
      `${this.root(project)}/jobs/${jobId}/retry`,
      undefined,
      true,
    );
    return job(data);
  }
}

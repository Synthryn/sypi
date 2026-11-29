import { parseLenient } from "./lenient.ts";
import {
  build,
  comment,
  file,
  list,
  pipeline,
  pull,
  record,
  repo,
  step,
  text,
  type Build,
  type FileChange,
  type Json,
  type Pipeline,
  type Pull,
  type Repo,
  type Step,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "DELETE";
  /** Path and query below the API root, `/repositories/...`. */
  readonly path: string;
  /** The JSON body as text; empty for none. */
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
export class BitbucketError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Bitbucket refused the credentials; the username, app password or API token is missing, wrong or expired (store them with the basic scheme in the HTTP API connection).",
  403: "The credentials may not do this; reading needs repository and pull request read scopes, approving, commenting, merging and pipelines need the write ones.",
  404: "Not found, or the credentials cannot see it (a private repository answers 404 to anyone without access).",
  429: "Bitbucket's rate limit was reached; wait a minute.",
};

/** One page of a list. */
export interface Found<T> {
  readonly items: T[];
  /** The path (below the API root) of the next page; "" on the last. */
  readonly next: string;
  /** The total Bitbucket counts, when it says (0 otherwise). */
  readonly size: number;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}

const WHO = (key: string) => `${key}.nickname,${key}.display_name`;
const PULL = [
  "id",
  "title",
  "state",
  "draft",
  WHO("author"),
  "source.branch.name",
  "destination.branch.name",
  "updated_on",
  "comment_count",
  "task_count",
  "links.html.href",
  "participants.role",
  "participants.approved",
  "participants.state",
  WHO("participants.user"),
];
/** `fields=` for a list: `next`, `size`, and the given fields of every value. */
const fields = (...names: string[]) =>
  `fields=${["next", "size", ...names.flatMap((name) => name.split(",")).map((name) => `values.${name}`)].join(",")}`;
const ROOT = "/repositories";

/** The merge options Bitbucket takes; every one is optional. */
export interface MergeOptions {
  readonly strategy?: string | undefined;
  readonly closeSource?: boolean | undefined;
}

export class Bitbucket {
  constructor(
    private readonly http: Transport,
    private readonly base: string,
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
      throw new BitbucketError(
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
      const error = body["error"];
      const said = typeof error === "string" ? error : record(error)["message"];
      throw new BitbucketError(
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
      );
    }
    // A write the server accepted is done even if its (empty or cut) answer says nothing.
    if (parsed.value === undefined && !mutating)
      throw new BitbucketError("The response was empty or not JSON.");
    return { data: parsed.value, truncated: response.truncated || !parsed.complete };
  }

  /** The path below the API root of a `next` link, or "" when it is not on this API. */
  private relative(link: unknown): string {
    const url = text(link);
    return url.startsWith(`${this.base}/`) ? url.slice(this.base.length) : "";
  }

  /** One page: `path` is the first page, `next` (a path Bitbucket gave) a later one. */
  private async rows<T>(
    path: string,
    next: string,
    make: (raw: unknown) => T | undefined,
  ): Promise<Found<T>> {
    const { data, truncated } = await this.call("GET", next || path);
    const page = record(data);
    // The last value of a cut list may be half read: it is dropped, never guessed.
    const values = truncated ? list(page["values"]).slice(0, -1) : list(page["values"]);
    const size = Number(page["size"]);
    return {
      items: values.flatMap((raw) => make(raw) ?? []),
      next: this.relative(page["next"]),
      size: Number.isSafeInteger(size) && size > 0 ? size : 0,
      truncated,
    };
  }

  repos(workspace: string, limit: number, next = ""): Promise<Found<Repo>> {
    return this.rows(
      `${ROOT}/${workspace}?sort=-updated_on&pagelen=${limit}&${fields(
        "full_name",
        "slug",
        "is_private",
        "language",
        "mainbranch.name",
        "updated_on",
        "links.html.href",
      )}`,
      next,
      repo,
    );
  }

  /** Pull requests in one state (OPEN, MERGED or DECLINED), most recently changed first. */
  pulls(name: string, state: string, limit: number, next = ""): Promise<Found<Pull>> {
    return this.rows(
      `${ROOT}/${name}/pullrequests?state=${state.toUpperCase()}&sort=-updated_on&pagelen=${limit}&${fields(...PULL)}`,
      next,
      pull,
    );
  }
  async pull(name: string, id: number): Promise<{ found: Pull; truncated: boolean }> {
    const { data, truncated } = await this.call(
      "GET",
      `${ROOT}/${name}/pullrequests/${id}?fields=${[
        ...PULL,
        "description",
        "close_source_branch",
      ].join(",")}`,
    );
    const found = pull(data);
    if (!found) throw new BitbucketError(`The answer for pull request #${id} was cut short.`);
    return { found, truncated };
  }
  /** The files a pull request changes, with their line counts. */
  files(name: string, id: number, limit: number): Promise<Found<FileChange>> {
    return this.rows(
      `${ROOT}/${name}/pullrequests/${id}/diffstat?pagelen=${limit}&${fields(
        "status",
        "lines_added",
        "lines_removed",
        "new.path",
        "old.path",
      )}`,
      "",
      file,
    );
  }
  /** The newest comments, oldest first. */
  async comments(name: string, id: number, limit: number) {
    const found = await this.rows(
      `${ROOT}/${name}/pullrequests/${id}/comments?sort=-created_on&pagelen=${limit}&${fields(
        "content.raw",
        WHO("user"),
        "created_on",
        "deleted",
      )}`,
      "",
      comment,
    );
    return { items: found.items.toReversed(), truncated: found.truncated };
  }
  /** The builds reported on a pull request's latest commit. */
  builds(name: string, id: number): Promise<Found<Build>> {
    return this.rows(
      `${ROOT}/${name}/pullrequests/${id}/statuses?pagelen=20&${fields("name", "key", "state")}`,
      "",
      build,
    );
  }

  pipelines(name: string, limit: number, next = ""): Promise<Found<Pipeline>> {
    return this.rows(
      `${ROOT}/${name}/pipelines/?sort=-created_on&pagelen=${limit}&${PIPELINES}`,
      next,
      pipeline,
    );
  }
  /** A pipeline by the number the repository shows: Bitbucket's routes take its uuid, so the newest 100 are searched. */
  async pipelineNumbered(name: string, id: number): Promise<Pipeline> {
    const { items } = await this.pipelines(name, 100);
    const found = items.find((entry) => entry.id === id);
    if (!found) throw new BitbucketError(`No pipeline ${id} among the latest 100 of ${name}.`);
    return found;
  }
  async steps(name: string, uuid: string, limit: number): Promise<Found<Step>> {
    return this.rows(
      `${ROOT}/${name}/pipelines/${encodeURIComponent(uuid)}/steps/?pagelen=${limit}&${fields(
        "name",
        "state.name",
        "state.result.name",
        "duration_in_seconds",
      )}`,
      "",
      step,
    );
  }

  /** Approves a pull request as the connected account. */
  async approve(name: string, id: number): Promise<void> {
    await this.call("POST", `${ROOT}/${name}/pullrequests/${id}/approve`, undefined, true);
  }
  async unapprove(name: string, id: number): Promise<void> {
    await this.call("DELETE", `${ROOT}/${name}/pullrequests/${id}/approve`, undefined, true);
  }
  /** Adds a comment; returns the new comment's id. */
  async comment(name: string, id: number, body: string): Promise<number> {
    const { data } = await this.call(
      "POST",
      `${ROOT}/${name}/pullrequests/${id}/comments`,
      { content: { raw: body } },
      true,
    );
    const made = record(data)["id"];
    return typeof made === "number" ? made : 0;
  }
  async merge(name: string, id: number, options: MergeOptions): Promise<void> {
    await this.call("POST", `${ROOT}/${name}/pullrequests/${id}/merge`, mergeBody(options), true);
  }
  /** Starts a pipeline on the same branch or tag and commit as `again`; returns the new one. */
  async rerun(name: string, again: Pipeline): Promise<Pipeline | undefined> {
    const { data } = await this.call("POST", `${ROOT}/${name}/pipelines/`, rerunBody(again), true);
    return pipeline(data);
  }
}

const PIPELINES = fields(
  "uuid",
  "build_number",
  "state.name",
  "state.result.name",
  "target.ref_name",
  "target.ref_type",
  "target.commit.hash",
  "created_on",
  "duration_in_seconds",
  WHO("creator"),
);

/** The merge request body, or undefined when the repository's own defaults apply. */
export function mergeBody({ strategy, closeSource }: MergeOptions): Json | undefined {
  const body: Json = {};
  if (strategy) body["merge_strategy"] = strategy;
  if (closeSource !== undefined) body["close_source_branch"] = closeSource;
  return Object.keys(body).length > 0 ? body : undefined;
}
/** What starts a pipeline like `again`: its branch or tag, pinned to its commit. */
export const rerunBody = (again: Pipeline): Json => ({
  target: {
    type: "pipeline_ref_target",
    ref_type: again.refType,
    ref_name: again.ref,
    ...(again.commit ? { commit: { type: "commit", hash: again.commit } } : {}),
  },
});

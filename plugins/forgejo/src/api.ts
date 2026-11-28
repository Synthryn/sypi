import { parseLenient } from "./lenient.ts";
import {
  changedFile,
  check,
  comment,
  issue,
  items,
  job,
  label,
  pull,
  pullDetail,
  record,
  repo,
  review,
  reviewComment,
  run,
  type Check,
  type CheckState,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST";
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

/** `effects` is "none" unless a POST may already have been delivered when it failed. */
export class ForgejoError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Forgejo refused the request as unauthenticated; the destination needs a Forgejo token.",
  403: "Forgejo denied access; the token lacks the needed scope or the repository is private.",
  404: "Not found, not visible without a token, or this Forgejo version has no such endpoint.",
};

export interface Page {
  readonly limit: number;
  readonly page: number;
}
export interface Listed<T> {
  readonly items: T[];
  /** True when the response was cut off by the host cap, so more items may exist. */
  readonly truncated: boolean;
}
export type Repository = `${string}/${string}`;
type Query = Record<string, string | number | undefined>;

export class Forgejo {
  /** `baseUrl` is the API root, e.g. https://git.example.org/api/v1. */
  constructor(
    private readonly baseUrl: string,
    private readonly http: Transport,
  ) {}

  private url(path: string, query: Query = {}): string {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) url.searchParams.set(key, String(value));
    return url.href;
  }
  private repoPath(repository: Repository, rest = ""): string {
    const [owner = "", name = ""] = repository.split("/");
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${rest}`;
  }
  private async get(
    path: string,
    query: Query,
    accept: string,
    extra: Record<string, string> = {},
  ): Promise<{ body: string; truncated: boolean }> {
    const response = await this.http({
      method: "GET",
      url: this.url(path, query),
      headers: { Accept: accept, ...extra },
      body: "",
    });
    return this.checked(response);
  }
  private checked(response: HttpResponse, mutating = false): { body: string; truncated: boolean } {
    if (response.withheld)
      throw new ForgejoError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    if (response.status < 200 || response.status >= 300) {
      const message = text(record(safeJson(response.body))["message"]);
      const hint = STATUS_HINT[response.status];
      throw new ForgejoError(
        [`HTTP ${response.status}`, message, hint].filter((part) => part).join(": "),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    return { body: response.body, truncated: response.truncated };
  }
  private async json(
    path: string,
    query: Query = {},
  ): Promise<{ value: unknown; truncated: boolean }> {
    const { body, truncated } = await this.get(path, query, "application/json");
    let parsed;
    try {
      parsed = parseLenient(body);
    } catch {
      throw new ForgejoError("The response was not valid JSON.");
    }
    if (parsed.value === undefined) throw new ForgejoError("The response was empty or cut short.");
    return { value: parsed.value, truncated: truncated || !parsed.complete };
  }
  private async list<T>(
    path: string,
    query: Query,
    map: (value: unknown) => T,
  ): Promise<Listed<T>> {
    const { value, truncated } = await this.json(path, query);
    return { items: items(value).map(map), truncated };
  }

  async repository(repository: Repository) {
    const { value, truncated } = await this.json(this.repoPath(repository));
    return { repo: repo(value), truncated };
  }
  pulls(repository: Repository, state: string, { limit, page }: Page) {
    return this.list(this.repoPath(repository, "/pulls"), { state, limit, page }, pull);
  }
  async pull(repository: Repository, number: number) {
    const { value, truncated } = await this.json(this.repoPath(repository, `/pulls/${number}`));
    return { pull: pullDetail(value), truncated };
  }
  files(repository: Repository, number: number, { limit, page }: Page) {
    return this.list(
      this.repoPath(repository, `/pulls/${number}/files`),
      { limit, page },
      changedFile,
    );
  }
  /** Combined commit status; its `statuses` are the checks of that commit. */
  async checks(repository: Repository, sha: string) {
    const { value, truncated } = await this.json(
      this.repoPath(repository, `/commits/${encodeURIComponent(sha)}/status`),
    );
    const raw = record(value);
    const checks: Check[] = items(raw["statuses"]).map(check);
    const state = text(raw["state"]);
    const overall: CheckState =
      state === "success" || state === "failure" || state === "warning"
        ? state
        : state === "error"
          ? "failure"
          : "pending";
    return { state: checks.length === 0 && state === "" ? null : overall, checks, truncated };
  }
  async diff(repository: Repository, number: number) {
    const { body, truncated } = await this.get(
      this.repoPath(repository, `/pulls/${number}.diff`),
      {},
      "text/plain",
    );
    return { diff: body, truncated };
  }
  reviews(repository: Repository, number: number, { limit, page }: Page) {
    return this.list(
      this.repoPath(repository, `/pulls/${number}/reviews`),
      { limit, page },
      review,
    );
  }
  reviewComments(repository: Repository, number: number, reviewId: number) {
    return this.list(
      this.repoPath(repository, `/pulls/${number}/reviews/${reviewId}/comments`),
      {},
      reviewComment,
    );
  }
  issues(repository: Repository, state: string, { limit, page }: Page, query?: string) {
    return this.list(
      this.repoPath(repository, "/issues"),
      { state, type: "issues", limit, page, q: query },
      issue,
    );
  }
  async issue(repository: Repository, number: number) {
    const { value, truncated } = await this.json(this.repoPath(repository, `/issues/${number}`));
    return {
      issue: { ...issue(value), body: text(record(value)["body"]) },
      truncated,
    };
  }
  comments(repository: Repository, number: number, { limit, page }: Page) {
    return this.list(
      this.repoPath(repository, `/issues/${number}/comments`),
      { limit, page },
      comment,
    );
  }
  labels(repository: Repository) {
    return this.list(this.repoPath(repository, "/labels"), { limit: 50 }, label);
  }
  runs(repository: Repository, status: string | undefined, { limit, page }: Page) {
    return this.json(this.repoPath(repository, "/actions/runs"), { status, limit, page }).then(
      ({ value, truncated }) => ({
        items: items(record(value)["workflow_runs"]).map(run),
        truncated,
      }),
    );
  }
  async run(repository: Repository, id: number) {
    const { value, truncated } = await this.json(this.repoPath(repository, `/actions/runs/${id}`));
    return { run: run(value), truncated };
  }
  jobs(repository: Repository, runId: number) {
    return this.list(this.repoPath(repository, `/actions/runs/${runId}/jobs`), {}, job);
  }
  /** `tail` asks for the end of the log; servers that ignore Range return the start instead. */
  async logs(
    repository: Repository,
    jobId: number,
    options: { step?: number; filter?: string; tail: boolean },
  ) {
    const { body, truncated } = await this.get(
      this.repoPath(repository, `/actions/jobs/${jobId}/logs`),
      { format: "text", step: options.step, q: options.filter },
      "text/plain",
      options.tail && options.filter === undefined ? { Range: "bytes=-4000" } : {},
    );
    return { text: body, truncated };
  }
  /** POSTs JSON to an already-approved endpoint; returns where the result lives, if the host says. */
  async post(url: string, payload: Record<string, unknown>) {
    const response = await this.http({
      method: "POST",
      url,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    // A credentialed destination may withhold the body; the status still says what happened.
    const { body } = this.checked(
      response.withheld ? { status: response.status, body: "", truncated: false } : response,
      true,
    );
    const created = record(safeJson(body));
    const number = created["number"];
    return {
      status: response.status,
      url: text(created["html_url"]),
      number: Number.isSafeInteger(number) ? (number as number) : 0,
    };
  }
  apiUrl(repository: Repository, rest: string): string {
    return this.url(this.repoPath(repository, rest));
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
function safeJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

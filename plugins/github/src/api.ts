import { GithubError, type HttpResponse, type Transport } from "./http.ts";
import { parseLenient } from "./lenient.ts";
import {
  changedFile,
  checkRun,
  codeHit,
  comment,
  commitStatus,
  isPullRequest,
  issue,
  items,
  job,
  pull,
  pullDetail,
  record,
  release,
  repo,
  reviewComment,
  run,
  text,
  type Check,
  type Issue,
  type Pull,
} from "./models.ts";

const JSON_TYPE = "application/vnd.github+json";

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "GitHub refused the credentials; sign in again with `gh auth login` or replace the stored token.",
  403: "GitHub denied access: the login lacks the needed scope, the repository is private, or the rate limit is used up.",
  404: "Not found, or not visible with this login.",
  422: "GitHub rejected the request as invalid.",
};

export interface Page {
  readonly limit: number;
  readonly page: number;
}
export interface Listed<T> {
  readonly items: T[];
  /** True when the response was cut off, so more items may exist. */
  readonly truncated: boolean;
}
export type Repository = `${string}/${string}`;
type Query = Record<string, string | number | undefined>;

const clean = (query: Query): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query)
      .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
function safeJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** A list read from a cut-off response: its last entry was cut mid-way, so it is left out. */
const whole = (value: unknown, truncated: boolean): unknown[] => {
  const list = items(value);
  return truncated ? list.slice(0, -1) : list;
};

export class Github {
  constructor(
    private readonly http: Transport,
    private readonly logBytes = 2 * 1024 * 1024,
  ) {}

  private repoPath(repository: Repository, rest = ""): string {
    const [owner = "", name = ""] = repository.split("/");
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${rest}`;
  }
  private checked(response: HttpResponse, mutating = false): { body: string; truncated: boolean } {
    if (response.withheld)
      throw new GithubError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    if (response.status < 200 || response.status >= 300) {
      const message = text(record(safeJson(response.body))["message"]);
      throw new GithubError(
        [`HTTP ${response.status}`, message, STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": "),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    return { body: response.body, truncated: response.truncated };
  }
  private async get(path: string, query: Query, accept: string, limit?: number) {
    return this.checked(
      await this.http({
        method: "GET",
        path,
        query: clean(query),
        accept,
        body: "",
        ...(limit === undefined ? {} : { limit }),
      }),
    );
  }
  private async json(path: string, query: Query = {}, accept = JSON_TYPE) {
    const { body, truncated } = await this.get(path, query, accept);
    let parsed;
    try {
      parsed = parseLenient(body);
    } catch {
      throw new GithubError("The response was not valid JSON.");
    }
    if (parsed.value === undefined) throw new GithubError("The response was empty or cut short.");
    return { value: parsed.value, truncated: truncated || !parsed.complete };
  }
  private async list<T>(
    path: string,
    query: Query,
    map: (value: unknown) => T,
    accept = JSON_TYPE,
  ): Promise<Listed<T>> {
    const { value, truncated } = await this.json(path, query, accept);
    return { items: whole(value, truncated).map(map), truncated };
  }

  async repository(repository: Repository) {
    const { value, truncated } = await this.json(this.repoPath(repository));
    return { repo: repo(value), truncated };
  }
  pulls(
    repository: Repository,
    state: string,
    { limit, page }: Page,
    head?: string,
  ): Promise<Listed<Pull>> {
    return this.list(
      this.repoPath(repository, "/pulls"),
      { state, per_page: limit, page, head },
      pull,
    );
  }
  /** Pull requests narrowed by author or label; only search can filter them, and it does not report branches. */
  async searchPulls(
    repository: Repository,
    state: string,
    { limit, page }: Page,
    filter: { author?: string | undefined; label?: string | undefined },
  ): Promise<Listed<Pull>> {
    const qualifiers = [
      `repo:${repository}`,
      "is:pr",
      state === "all" ? "" : `is:${state}`,
      filter.author === undefined ? "" : `author:${filter.author}`,
      filter.label === undefined ? "" : `label:"${filter.label.replaceAll('"', "")}"`,
    ].filter((part) => part);
    const found = await this.json("/search/issues", {
      q: qualifiers.join(" "),
      per_page: limit,
      page,
    });
    return {
      items: whole(record(found.value)["items"], found.truncated).map(pull),
      truncated: found.truncated,
    };
  }
  async pull(repository: Repository, number: number) {
    const { value, truncated } = await this.json(this.repoPath(repository, `/pulls/${number}`));
    return { pull: pullDetail(value), truncated };
  }
  files(repository: Repository, number: number, { limit, page }: Page) {
    return this.list(
      this.repoPath(repository, `/pulls/${number}/files`),
      { per_page: limit, page },
      changedFile,
    );
  }
  /** Check runs and legacy commit statuses of a commit, as one list. */
  async checks(repository: Repository, sha: string) {
    const at = encodeURIComponent(sha);
    const runs = await this.json(this.repoPath(repository, `/commits/${at}/check-runs`), {
      per_page: 50,
    });
    const statuses = await this.json(this.repoPath(repository, `/commits/${at}/status`));
    const checks: Check[] = [
      ...whole(record(runs.value)["check_runs"], runs.truncated).map(checkRun),
      ...whole(record(statuses.value)["statuses"], statuses.truncated).map(commitStatus),
    ];
    return { checks, truncated: runs.truncated || statuses.truncated };
  }
  async diff(repository: Repository, number: number) {
    return this.get(
      this.repoPath(repository, `/pulls/${number}`),
      {},
      "application/vnd.github.diff",
    ).then(({ body, truncated }) => ({ diff: body, truncated }));
  }
  reviewComments(repository: Repository, number: number, { limit, page }: Page) {
    return this.list(
      this.repoPath(repository, `/pulls/${number}/comments`),
      { per_page: limit, page },
      reviewComment,
    );
  }
  async issues(
    repository: Repository,
    state: string,
    { limit, page }: Page,
    options: {
      query?: string | undefined;
      labels?: string | undefined;
      author?: string | undefined;
    } = {},
  ): Promise<Listed<Issue>> {
    if (options.query) {
      const qualifier = state === "all" ? "" : ` is:${state}`;
      const author = options.author === undefined ? "" : ` author:${options.author}`;
      const found = await this.json("/search/issues", {
        q: `repo:${repository} is:issue${qualifier}${author} ${options.query}`,
        per_page: limit,
        page,
      });
      return {
        items: whole(record(found.value)["items"], found.truncated).map(issue),
        truncated: found.truncated,
      };
    }
    const { value, truncated } = await this.json(this.repoPath(repository, "/issues"), {
      state,
      per_page: limit,
      page,
      labels: options.labels,
      creator: options.author,
    });
    // The issues endpoint also lists pull requests.
    return {
      items: whole(value, truncated)
        .filter((entry) => !isPullRequest(entry))
        .map(issue),
      truncated,
    };
  }
  async issue(repository: Repository, number: number) {
    const { value, truncated } = await this.json(this.repoPath(repository, `/issues/${number}`));
    return { issue: { ...issue(value), body: text(record(value)["body"]) }, truncated };
  }
  comments(repository: Repository, number: number, { limit, page }: Page) {
    return this.list(
      this.repoPath(repository, `/issues/${number}/comments`),
      { per_page: limit, page },
      comment,
    );
  }
  async runs(
    repository: Repository,
    filter: { status?: string | undefined; branch?: string | undefined },
    { limit, page }: Page,
  ) {
    const { value, truncated } = await this.json(this.repoPath(repository, "/actions/runs"), {
      ...filter,
      per_page: limit,
      page,
    });
    return { items: whole(record(value)["workflow_runs"], truncated).map(run), truncated };
  }
  async run(repository: Repository, id: number) {
    const { value, truncated } = await this.json(this.repoPath(repository, `/actions/runs/${id}`));
    return { run: run(value), truncated };
  }
  async jobs(repository: Repository, runId: number) {
    const { value, truncated } = await this.json(
      this.repoPath(repository, `/actions/runs/${runId}/jobs`),
      { per_page: 30 },
    );
    return { items: whole(record(value)["jobs"], truncated).map(job), truncated };
  }
  /** The log is served by a redirect to storage, which only the GitHub CLI follows. */
  async logs(repository: Repository, jobId: number) {
    const path = this.repoPath(repository, `/actions/jobs/${jobId}/logs`);
    const response = await this.http({
      method: "GET",
      path,
      query: {},
      accept: JSON_TYPE,
      body: "",
      limit: this.logBytes,
    });
    if (response.status >= 300 && response.status < 400)
      throw new GithubError(
        "Job logs are served by a redirect that the network destinations refuse; sign in with the GitHub CLI (`gh auth login`) to read them.",
      );
    const { body, truncated } = this.checked(response);
    return { text: body, truncated };
  }
  async searchCode(query: string, repository: Repository | undefined, { limit, page }: Page) {
    const q = repository === undefined ? query : `${query} repo:${repository}`;
    const { value, truncated } = await this.json(
      "/search/code",
      { q, per_page: limit, page },
      "application/vnd.github.text-match+json",
    );
    const raw = record(value);
    return {
      items: whole(raw["items"], truncated).map(codeHit),
      total: Number.isSafeInteger(raw["total_count"]) ? (raw["total_count"] as number) : null,
      truncated,
    };
  }
  releases(repository: Repository, { limit, page }: Page) {
    return this.list(this.repoPath(repository, "/releases"), { per_page: limit, page }, release);
  }
  async release(repository: Repository, tag: string | undefined) {
    const { value, truncated } = await this.json(
      this.repoPath(
        repository,
        tag === undefined ? "/releases/latest" : `/releases/tags/${encodeURIComponent(tag)}`,
      ),
    );
    return { release: release(value), truncated };
  }
  /** Sends JSON to an already-approved endpoint; returns where the result lives, if the host says. */
  async post(
    path: string,
    payload: Record<string, unknown>,
    method: "POST" | "PATCH" | "PUT" = "POST",
  ) {
    const response = await this.http({
      method,
      path,
      query: {},
      accept: JSON_TYPE,
      body: JSON.stringify(payload),
    });
    // A credentialed destination may withhold the body; the status still says what happened.
    const { body } = this.checked(
      response.withheld ? { status: response.status, body: "", truncated: false } : response,
      true,
    );
    return { status: response.status, url: text(record(safeJson(body))["html_url"]) };
  }
  postPath(repository: Repository, rest: string): string {
    return this.repoPath(repository, rest);
  }
}

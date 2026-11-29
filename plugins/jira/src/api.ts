import { parseLenient } from "./lenient.ts";
import {
  comment,
  issue,
  list,
  record,
  text,
  transition,
  person,
  type Comment,
  type Issue,
  type Person,
  type Transition,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST";
  readonly url: string;
  /** JSON text; empty for a GET. */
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
export class JiraError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Jira refused the request as unauthenticated; the token is missing, wrong or revoked (Cloud: scheme plain with `Basic ` + base64 of email:api-token; Data Center: scheme Bearer with a personal access token).",
  403: "Jira denied access; the account lacks permission for this (or a CAPTCHA lock needs a browser login).",
  404: "Not found: the issue or project does not exist or is not visible to this account.",
  429: "Jira's rate limit was reached; wait a minute.",
};

export interface Page<T> {
  readonly items: T[];
  /** Jira says there are more than were fetched. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}

/** The fields a list needs; the description and comments are left to a single-issue read. */
const LIST_FIELDS = "summary,status,assignee,priority,issuetype,labels,project,updated,duedate";
const KEY = /^[A-Za-z][A-Za-z0-9_]{1,31}-[1-9][0-9]{0,8}$/u;

export class Jira {
  private readonly memo = new Map<string, Promise<unknown>>();
  constructor(
    readonly site: string,
    readonly cloud: boolean,
    private readonly http: Transport,
  ) {}

  /** `/rest/api/3` on Cloud, `/rest/api/2` on Data Center. */
  url(path: string, query: Record<string, string | number> = {}): string {
    const out = new URL(`${this.site}/rest/api/${this.cloud ? 3 : 2}${path}`);
    for (const [name, value] of Object.entries(query)) out.searchParams.set(name, String(value));
    return out.href;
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

  /** Throws for an unsuccessful status; a withheld body is fine for a write that reports success. */
  private checked(response: HttpResponse, mutating: boolean): HttpResponse {
    if (response.withheld && !mutating)
      throw new JiraError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    if (response.status < 200 || response.status >= 300) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(response.body);
      } catch {
        // an HTML error page or an empty body: the status alone is reported
      }
      const body = record(parsed);
      const message = [
        ...list(body["errorMessages"]).map(text),
        ...Object.values(record(body["errors"])).map(text),
        text(body["message"]),
      ]
        .filter((entry) => entry)
        .join("; ");
      throw new JiraError(
        [`HTTP ${response.status}`, message, STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": "),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    }
    return response;
  }

  async json(url: string): Promise<{ value: unknown; truncated: boolean }> {
    const response = this.checked(await this.http({ method: "GET", url, body: "" }), false);
    let parsed;
    try {
      parsed = parseLenient(response.body);
    } catch {
      throw new JiraError("The response was not valid JSON.");
    }
    if (parsed.value === undefined) throw new JiraError("The response was empty or cut short.");
    return { value: parsed.value, truncated: response.truncated || !parsed.complete };
  }

  /** The signed-in user. */
  me(): Promise<Person> {
    return this.once("me", async () => person((await this.json(this.url("/myself"))).value));
  }

  /** Issues matching a JQL query, in the few fields a list shows. */
  async search(jql: string, max: number): Promise<Page<Issue>> {
    // Cloud retired /search (it answers 410): /search/jql pages by token and has no total.
    const { value, truncated } = await this.json(
      this.url(this.cloud ? "/search/jql" : "/search", {
        jql,
        maxResults: max,
        fields: LIST_FIELDS,
      }),
    );
    const raw = record(value);
    const found = list(raw["issues"]).map((entry) => issue(entry, this.site));
    const more = this.cloud
      ? raw["isLast"] === false
      : Number(raw["total"]) > Number(raw["startAt"] ?? 0) + found.length;
    return { items: found.filter((entry) => entry.key !== ""), more, truncated };
  }

  /** One issue by key with its description and newest comments. */
  async issue(
    key: string,
    commentsShown: number,
  ): Promise<{ issue: Issue; comments: Comment[]; moreComments: boolean; truncated: boolean }> {
    if (!KEY.test(key)) throw new JiraError(`“${key}” is not an issue key such as ENG-12.`);
    const got = await this.json(
      this.url(`/issue/${encodeURIComponent(key)}`, { fields: `${LIST_FIELDS},description` }),
    );
    const found = issue(got.value, this.site);
    if (found.key === "") throw new JiraError(`Issue ${key} was not found.`);
    if (commentsShown === 0)
      return { issue: found, comments: [], moreComments: false, truncated: got.truncated };
    const asked = await this.json(
      this.url(`/issue/${encodeURIComponent(key)}/comment`, {
        orderBy: "-created",
        maxResults: commentsShown,
      }),
    );
    const given = record(asked.value);
    const comments = list(given["comments"]).map(comment);
    return {
      issue: found,
      comments: comments.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)),
      moreComments: Number(given["total"]) > comments.length,
      truncated: got.truncated || asked.truncated,
    };
  }

  /** The moves open to an issue from its current status. */
  transitions(key: string): Promise<Transition[]> {
    return this.once(`transitions:${key}`, async () =>
      list(
        record((await this.json(this.url(`/issue/${encodeURIComponent(key)}/transitions`))).value)[
          "transitions"
        ],
      ).map(transition),
    );
  }

  /** A transition by id, name, or the name of the status it leads to. */
  async resolveTransition(key: string, ref: string): Promise<Transition> {
    const all = await this.transitions(key);
    const wanted = ref.trim().toLowerCase();
    const found =
      all.find((entry) => entry.id === ref.trim()) ??
      all.find((entry) => entry.name.toLowerCase() === wanted) ??
      all.find((entry) => entry.to.name.toLowerCase() === wanted);
    if (!found)
      throw new JiraError(
        `No transition “${ref}” for ${key}. Available: ${all.map((entry) => (entry.to.name && entry.to.name !== entry.name ? `${entry.name} → ${entry.to.name}` : entry.name)).join(", ") || "none"}.`,
      );
    return found;
  }

  /** Sends JSON to the already-approved URL; returns the parsed answer (empty for a 204). */
  async write(method: "POST", url: string, payload: unknown) {
    const response = await this.http({ method, url, body: JSON.stringify(payload) });
    const checked = this.checked(
      response.withheld ? { status: response.status, body: "", truncated: false } : response,
      true,
    );
    let body: unknown;
    try {
      body = JSON.parse(checked.body);
    } catch {
      body = undefined;
    }
    return record(body);
  }
}

export { KEY };

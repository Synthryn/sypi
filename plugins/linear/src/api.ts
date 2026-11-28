import { parseLenient } from "./lenient.ts";
import {
  comment,
  cycle,
  issue,
  label,
  nodes,
  person,
  project,
  record,
  state,
  team,
  text,
  list,
  type Comment,
  type Cycle,
  type Issue,
  type Label,
  type Person,
  type Project,
  type State,
  type Team,
} from "./models.ts";

export interface HttpRequest {
  /** The GraphQL document and variables as JSON text. */
  readonly body: string;
  /** Whether the document is a mutation: a failure then leaves the outcome unknown. */
  readonly mutating: boolean;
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
export class LinearError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Linear refused the request as unauthenticated; the API key is missing, wrong or revoked (set it as the token of the HTTP API connection with the plain scheme: Linear takes a personal API key bare in the Authorization header).",
  403: "Linear denied access; the API key's user lacks permission for this.",
  429: "Linear's rate limit was reached; wait a minute.",
};

export interface Page<T> {
  readonly items: T[];
  /** Linear says there are more than were fetched. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
type Variables = Record<string, unknown>;

/** The issue fields a list needs; descriptions and comments are left to a single-issue read. */
const ISSUE =
  "id identifier title url priority updatedAt dueDate state { id name type } assignee { id name displayName email } labels(first: 8) { nodes { id name } } team { id key } project { name } cycle { number name }";

export class Linear {
  private readonly memo = new Map<string, Promise<unknown>>();
  constructor(private readonly http: Transport) {}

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

  /** Runs one GraphQL document; returns its `data` and whether the response was cut short. */
  async gql(
    query: string,
    variables: Variables = {},
    mutating = false,
  ): Promise<{ data: Record<string, unknown>; truncated: boolean }> {
    const response = await this.http({ body: JSON.stringify({ query, variables }), mutating });
    if (response.withheld && !mutating)
      throw new LinearError(
        `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
      );
    // A destination that withholds credentialed bodies still reports the status of a write.
    if (response.withheld && response.status >= 200 && response.status < 300)
      return { data: {}, truncated: false };
    let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
    try {
      parsed = parseLenient(response.body);
    } catch {
      // handled below
    }
    const body = record(parsed.value);
    const errors = list(body["errors"]).map((entry) => {
      const raw = record(entry);
      return (
        text(record(raw["extensions"])["userPresentableMessage"]) || text(raw["message"]) || "error"
      );
    });
    if (response.status < 200 || response.status >= 300 || errors.length > 0)
      throw new LinearError(
        [`HTTP ${response.status}`, errors.join("; "), STATUS_HINT[response.status]]
          .filter((part) => part)
          .join(": "),
        // A server error may still have applied the write; a client error did not.
        mutating && response.status >= 500 ? "unknown" : "none",
      );
    if (parsed.value === undefined) throw new LinearError("The response was empty or not JSON.");
    return {
      data: record(body["data"]),
      truncated: response.truncated || !parsed.complete,
    };
  }

  /** The viewer's issues of the given state types, in the few fields the panel needs. */
  async assigned(types: readonly string[], first: number): Promise<Page<Issue>> {
    const { data, truncated } = await this.gql(
      "query($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { id identifier title url priority state { id name type } team { id key } } pageInfo { hasNextPage } } }",
      {
        first,
        filter: { assignee: { isMe: { eq: true } }, state: { type: { in: types } } },
      },
    );
    const raw = record(data["issues"]);
    return {
      items: nodes(raw)
        .map(issue)
        .filter((entry) => entry.identifier !== ""),
      more: record(raw["pageInfo"])["hasNextPage"] === true,
      truncated,
    };
  }

  /** The key's own user, for "me". */
  me(): Promise<Person> {
    return this.once("me", async () =>
      person(record((await this.gql("{ viewer { id name displayName email } }")).data)["viewer"]),
    );
  }
  teams(): Promise<Team[]> {
    return this.once("teams", async () =>
      nodes(
        record(
          (await this.gql("{ teams(first: 100) { nodes { id key name description } } }")).data,
        )["teams"],
      ).map(team),
    );
  }
  private teamField<T>(
    kind: string,
    teamId: string,
    selection: string,
    map: (value: unknown) => T,
  ): Promise<T[]> {
    return this.once(`${kind}:${teamId}`, async () => {
      const { data } = await this.gql(
        `query($id: String!) { team(id: $id) { ${kind}(first: 100) { nodes { ${selection} } } } }`,
        { id: teamId },
      );
      return nodes(record(record(data["team"])[kind])).map(map);
    });
  }
  async states(teamId: string): Promise<State[]> {
    return (await this.teamField("states", teamId, "id name type position", state)).toSorted(
      (a, b) => a.position - b.position,
    );
  }
  members(teamId: string): Promise<Person[]> {
    return this.teamField("members", teamId, "id name displayName email", person);
  }
  /** Labels a team's issues can carry: the team's own and the workspace's. */
  labels(teamId: string): Promise<Label[]> {
    return this.once(`labels:${teamId}`, async () => {
      const { data } = await this.gql(
        "query($team: ID!) { issueLabels(first: 100, filter: { or: [{ team: { id: { eq: $team } } }, { team: { null: true } }] }) { nodes { id name } } }",
        { team: teamId },
      );
      return nodes(data["issueLabels"]).map(label);
    });
  }
  async cycles(teamId: string, view: string | undefined): Promise<Page<Cycle>> {
    const filter: Record<string, unknown> | undefined = {
      current: { isActive: { eq: true } },
      upcoming: { isFuture: { eq: true } },
      completed: { isPast: { eq: true } },
    }[view ?? ""];
    const { data, truncated } = await this.gql(
      "query($id: String!, $filter: CycleFilter) { team(id: $id) { cycles(first: 20, filter: $filter) { nodes { id number name startsAt endsAt isActive } pageInfo { hasNextPage } } } }",
      { id: teamId, ...(filter ? { filter } : {}) },
    );
    const raw = record(record(data["team"])["cycles"]);
    return {
      items: nodes(raw).map(cycle),
      more: record(raw["pageInfo"])["hasNextPage"] === true,
      truncated,
    };
  }
  async projects(teamId: string | undefined): Promise<Page<Project>> {
    const fields = "nodes { id name state targetDate } pageInfo { hasNextPage }";
    const { data, truncated } = teamId
      ? await this.gql(
          `query($id: String!) { team(id: $id) { projects(first: 50) { ${fields} } } }`,
          { id: teamId },
        )
      : await this.gql(`{ projects(first: 50) { ${fields} } }`);
    const raw = record(teamId ? record(data["team"])["projects"] : data["projects"]);
    return {
      items: nodes(raw).map(project),
      more: record(raw["pageInfo"])["hasNextPage"] === true,
      truncated,
    };
  }
  /** Issues matching a filter object (see Linear's IssueFilter), newest change first. */
  async issues(filter: Record<string, unknown>, first: number): Promise<Page<Issue>> {
    const { data, truncated } = await this.gql(
      `query($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE} } pageInfo { hasNextPage } } }`,
      { filter, first },
    );
    const raw = record(data["issues"]);
    return {
      items: nodes(raw)
        .map(issue)
        .filter((entry) => entry.identifier !== ""),
      more: record(raw["pageInfo"])["hasNextPage"] === true,
      truncated,
    };
  }
  async search(term: string, filter: Record<string, unknown>, first: number): Promise<Page<Issue>> {
    const { data, truncated } = await this.gql(
      `query($term: String!, $filter: IssueFilter, $first: Int) { searchIssues(term: $term, filter: $filter, first: $first) { nodes { ${ISSUE} } pageInfo { hasNextPage } } }`,
      { term, filter, first },
    );
    const raw = record(data["searchIssues"]);
    return {
      items: nodes(raw)
        .map(issue)
        .filter((entry) => entry.identifier !== ""),
      more: record(raw["pageInfo"])["hasNextPage"] === true,
      truncated,
    };
  }
  /** One issue by identifier (ENG-123) with its description and newest comments. */
  async issue(
    identifier: string,
    commentsShown: number,
  ): Promise<{ issue: Issue; comments: Comment[]; moreComments: boolean; truncated: boolean }> {
    const { data, truncated } = await this.gql(
      `query($id: String!, $comments: Int!) { issue(id: $id) { ${ISSUE} description comments(first: $comments) { nodes { body createdAt user { name displayName email } } pageInfo { hasNextPage } } } }`,
      { id: identifier, comments: Math.max(commentsShown, 1) },
    );
    const raw = record(data["issue"]);
    const found = issue(raw);
    if (found.id === "") throw new LinearError(`Issue ${identifier} was not found.`);
    const given = record(raw["comments"]);
    return {
      issue: found,
      comments: nodes(given)
        .map(comment)
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)),
      moreComments: record(given["pageInfo"])["hasNextPage"] === true,
      truncated,
    };
  }

  /** The team a call means: a key or a name, case-insensitively. */
  async resolveTeam(ref: string): Promise<Team> {
    const all = await this.teams();
    const wanted = ref.trim().toLowerCase();
    const found = all.find(
      (entry) =>
        entry.id === ref.trim() ||
        entry.key.toLowerCase() === wanted ||
        entry.name.toLowerCase() === wanted,
    );
    if (!found)
      throw new LinearError(
        `No team “${ref}”. Teams: ${all.map((entry) => `${entry.key} (${entry.name})`).join(", ") || "none visible"}.`,
      );
    return found;
  }
  /** A state by name or, failing that, by type (the first of that type). */
  async resolveState(teamId: string, ref: string): Promise<State> {
    const all = await this.states(teamId);
    const wanted = ref.trim().toLowerCase().replace("cancelled", "canceled");
    const found =
      all.find((entry) => entry.id === ref.trim() || entry.name.toLowerCase() === wanted) ??
      all.find((entry) => entry.type === wanted);
    if (!found)
      throw new LinearError(
        `No state “${ref}”. States: ${all.map((entry) => entry.name).join(", ")}.`,
      );
    return found;
  }
  async resolveLabels(teamId: string, refs: readonly string[]): Promise<Label[]> {
    const all = await this.labels(teamId);
    return refs.map((ref) => {
      const found = all.find(
        (entry) => entry.id === ref || entry.name.toLowerCase() === ref.trim().toLowerCase(),
      );
      if (!found)
        throw new LinearError(
          `No label “${ref}”. Labels: ${all.map((entry) => entry.name).join(", ")}.`,
        );
      return found;
    });
  }
  /** A person by `me`, name or email; Linear issues have a single assignee. */
  async resolveAssignee(teamId: string, ref: string): Promise<Person> {
    const wanted = ref.trim().toLowerCase();
    if (wanted === "me") return this.me();
    const all = await this.members(teamId);
    const found = all.find(
      (entry) =>
        entry.id === ref ||
        entry.email.toLowerCase() === wanted ||
        entry.name.toLowerCase() === wanted,
    );
    if (!found)
      throw new LinearError(
        `No member “${ref}” in this team. Members: ${all.map((entry) => entry.name || entry.email).join(", ")}.`,
      );
    return found;
  }
  async resolveProject(teamId: string, ref: string): Promise<Project> {
    const all = (await this.projects(teamId)).items;
    const wanted = ref.trim().toLowerCase();
    const found = all.find((entry) => entry.id === ref || entry.name.toLowerCase() === wanted);
    if (!found)
      throw new LinearError(
        `No project “${ref}”. Projects: ${all.map((entry) => entry.name).join(", ") || "none"}.`,
      );
    return found;
  }

  /** Sends a mutation to the already-approved endpoint; returns its payload (`success` is checked). */
  async mutate(query: string, variables: Variables, field: string) {
    const { data } = await this.gql(query, variables, true);
    const payload = record(data[field]);
    // A destination that withholds credentialed bodies gives no data, only the status.
    if (Object.keys(data).length > 0 && payload["success"] !== true)
      throw new LinearError(`Linear did not confirm the ${field} (success: false).`, "unknown");
    return payload;
  }
}

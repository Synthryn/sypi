import { afterEach, describe, expect, it } from "vitest";
import { createHarness, ENDPOINT, SETTINGS, type Route } from "./harness.ts";
import { DETAIL, ISSUE_LIST } from "./fixtures.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Route[] = []) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
type Table = {
  rows: string[][];
  columns: string[];
  summary: string;
  count: number;
  notes: string[];
  truncated: boolean;
};
const table = async (h: ReturnType<typeof createHarness>, tool: string, input: unknown) =>
  (await h.invoke(tool, input)) as unknown as Table;
const last = (h: ReturnType<typeof createHarness>) => h.sent.at(-1)?.variables ?? {};

describe("reading", () => {
  it("lists teams and states from the documented connection shapes", async () => {
    const h = start();
    expect((await table(h, "linear.team.list", {})).rows).toEqual([
      ["ENG", "Engineering", "Ships the product"],
      ["OPS", "Operations", "–"],
    ]);
    const states = await table(h, "linear.state.list", { team: "eng" });
    expect(states.rows.map((row) => row.slice(0, 2))).toEqual([
      ["Backlog", "backlog"],
      ["Todo", "unstarted"],
      ["In Progress", "started"],
      ["Done", "completed"],
      ["Canceled", "canceled"],
    ]);
    expect(states.summary).toBe("5 states in ENG");
  });

  it("names the teams that exist when the team is wrong or ambiguous", async () => {
    const h = start();
    await expect(h.invoke("linear.state.list", { team: "nope" })).rejects.toThrow(
      /No team “nope”. Teams: ENG \(Engineering\), OPS \(Operations\)/u,
    );
    await expect(h.invoke("linear.state.list", {})).rejects.toThrow(/Name the team.*ENG, OPS/u);
  });

  it("sends every document as a POST to the endpoint through the consented destination, with no secret header", async () => {
    const h = start();
    await table(h, "linear.issue.list", { team: "ENG" });
    expect(h.sent.length).toBeGreaterThan(0);
    for (const entry of h.sent) {
      expect(entry.destination).toBe("linear-post");
      expect(entry.url).toBe(ENDPOINT);
      expect(Object.keys(entry.headers).toSorted()).toEqual(["Accept", "Content-Type"]);
    }
  });

  it("filters on Linear's side: every argument becomes part of the IssueFilter", async () => {
    const h = start();
    const result = await table(h, "linear.issue.list", {
      team: "eng",
      state: "In Progress",
      assignee: "me",
      label: "Bug",
      cycle: "current",
      project: "Website",
      priority: "high",
      limit: 4,
    });
    expect(last(h)).toEqual({
      first: 4,
      filter: {
        team: { id: { eq: "t-eng" } },
        state: { name: { eqIgnoreCase: "In Progress" } },
        assignee: { isMe: { eq: true } },
        labels: { some: { name: { eqIgnoreCase: "Bug" } } },
        cycle: { isActive: { eq: true } },
        project: { name: { containsIgnoreCase: "Website" } },
        priority: { eq: 2 },
      },
    });
    expect(result.summary).toBe(
      "5 issues (team=eng, state=In Progress, assignee=me, label=Bug, cycle=current, project=Website, priority=high)",
    );
  });

  it("reads a state given as a type, an assignee as email or name, a cycle as a number", async () => {
    const h = start();
    await table(h, "linear.issue.list", {
      state: "cancelled",
      assignee: "ana@example.org",
      cycle: "12",
    });
    expect(last(h)["filter"]).toEqual({
      state: { type: { eq: "canceled" } },
      assignee: { email: { eqIgnoreCase: "ana@example.org" } },
      cycle: { number: { eq: 12 } },
    });
    await table(h, "linear.issue.list", { assignee: "ana" });
    expect(last(h)["filter"]).toEqual({
      assignee: {
        or: [
          { name: { containsIgnoreCase: "ana" } },
          { displayName: { containsIgnoreCase: "ana" } },
        ],
      },
    });
    await table(h, "linear.issue.list", { assignee: "none" });
    expect(last(h)["filter"]).toEqual({ assignee: { null: true } });
  });

  it("shows rows with the state, a named priority, the assignee and labels", async () => {
    const h = start();
    const found = await table(h, "linear.issue.list", {});
    expect(found.columns).toEqual(["Issue", "Title", "State", "Priority", "Assignee", "Labels"]);
    expect(found.rows[0]).toEqual([
      "ENG-1",
      "Fix the header",
      "In Progress",
      "high",
      "jarod",
      "Bug",
    ]);
    expect(found.rows[4]).toEqual([
      "ENG-5",
      "Ship the footer",
      "In Progress",
      "urgent",
      "jarod",
      "–",
    ]);
  });

  it("uses the configured team and limit when the call names none, and says when more match", async () => {
    const more: Route = {
      match: "labels(first: 8)",
      reply: {
        status: 200,
        body: { data: { issues: { ...ISSUE_LIST, pageInfo: { hasNextPage: true } } } },
      },
    };
    const h = start({ team: "ops", limit: 2 }, [more]);
    const found = await table(h, "linear.issue.list", {});
    expect(last(h)).toMatchObject({ first: 2, filter: { team: { id: { eq: "t-ops" } } } });
    expect(found.notes).toEqual(["More than 2 match; raise limit or narrow the filters."]);
  });

  it("searches by words, narrowed by the same filters", async () => {
    const h = start();
    const found = await table(h, "linear.issue.search", { query: "header", team: "ENG", limit: 3 });
    expect(last(h)).toEqual({
      term: "header",
      first: 3,
      filter: { team: { id: { eq: "t-eng" } } },
    });
    expect(found.summary).toBe("1 match for “header”");
    expect(found.rows[0]?.[0]).toBe("ENG-1");
  });

  it("lists cycles and projects of a team", async () => {
    const h = start();
    const cycles = await table(h, "linear.cycle.list", { team: "ENG", view: "current" });
    expect(last(h)).toMatchObject({ id: "t-eng", filter: { isActive: { eq: true } } });
    expect(cycles.rows).toEqual([["Cycle 12", "12", "2026-11-17", "2026-11-30", "yes"]]);
    const projects = await table(h, "linear.project.list", { team: "ENG" });
    expect(projects.rows).toEqual([["Website", "started", "2026-12-31"]]);
  });

  it("views an issue with its fields and the newest comments first", async () => {
    const h = start();
    const view = (await h.invoke("linear.issue.view", { identifier: "eng-1" })) as unknown as {
      meta: { key: string; value: string }[];
      rows: string[][];
      text: string;
      url: string;
    };
    expect(h.sent[0]?.variables).toEqual({ id: "ENG-1", comments: 5 });
    expect(Object.fromEntries(view.meta.map((m) => [m.key, m.value]))).toMatchObject({
      State: "In Progress",
      Priority: "high",
      Assignee: "jarod",
      Labels: "Bug",
      Project: "Website",
      Cycle: "Cycle 12",
    });
    expect(view.rows.map((row) => [row[0], row[2]])).toEqual([
      ["ana", "Reproduced on Safari."],
      ["jarod", "Looking into it."],
    ]);
    expect(view.url).toBe(DETAIL.url);
    expect(view.text).toContain("The header jumps on scroll.");
  });

  it("cuts a long description at descriptionChars and shows fewer comments when set", async () => {
    const long = { ...DETAIL, description: "x".repeat(300) };
    const h = start({ descriptionChars: 100, commentsShown: 1 }, [
      { match: "issue(id:", reply: { status: 200, body: { data: { issue: long } } } },
    ]);
    const view = (await h.invoke("linear.issue.view", { identifier: "ENG-1" })) as unknown as {
      text: string;
      rows: string[][];
    };
    expect(view.text).toHaveLength(100);
    expect(view.text.endsWith("…")).toBe(true);
    expect(view.rows).toHaveLength(1);
    expect(h.sent[0]?.variables).toEqual({ id: "ENG-1", comments: 1 });
  });

  it("keeps the rows that arrived whole when the host cut the response", async () => {
    const body = JSON.stringify({ data: { issues: ISSUE_LIST } });
    const h = start({}, [
      {
        match: "labels(first: 8)",
        reply: { status: 200, body: body.slice(0, body.indexOf('"ENG-3"') + 4), truncated: true },
      },
    ]);
    const found = await table(h, "linear.issue.list", {});
    expect(found.truncated).toBe(true);
    expect(found.rows.map((row) => row[0])).toEqual(["ENG-1", "ENG-2"]);
  });

  it("reports an unknown issue", async () => {
    const h = start();
    await expect(h.invoke("linear.issue.view", { identifier: "ENG-404" })).rejects.toThrow(
      /Issue ENG-404 was not found/u,
    );
  });
});

describe("failures", () => {
  it("turns GraphQL errors into words, even on HTTP 200", async () => {
    const h = start({}, [
      {
        match: "teams(first",
        reply: {
          status: 200,
          body: {
            errors: [
              { message: "boom", extensions: { userPresentableMessage: "Team access denied" } },
            ],
          },
        },
      },
    ]);
    await expect(h.invoke("linear.team.list", {})).rejects.toThrow(/HTTP 200: Team access denied/u);
  });

  it("explains a refused key and the rate limit", async () => {
    const refused = start({}, [
      {
        match: "teams(first",
        reply: { status: 401, body: { errors: [{ message: "Authentication required" }] } },
      },
    ]);
    await expect(refused.invoke("linear.team.list", {})).rejects.toThrow(
      /API key is missing, wrong or revoked/u,
    );
    harness?.cleanup();
    const limited = start({}, [
      {
        match: "teams(first",
        reply: { status: 429, body: { errors: [{ message: "Rate limit exceeded" }] } },
      },
    ]);
    await expect(limited.invoke("linear.team.list", {})).rejects.toThrow(/rate limit/u);
  });

  it("says when the host withheld the body of a credentialed destination", async () => {
    const h = start({}, [
      {
        match: "teams(first",
        reply: { status: 200, body: "", withheld: "credential-bearing response withheld" },
      },
    ]);
    await expect(h.invoke("linear.team.list", {})).rejects.toThrow(/withheld the response body/u);
  });

  it("is not connected without a destination, and refuses an endpoint none covers", async () => {
    await expect(start({ destinations: [] }).invoke("linear.team.list", {})).rejects.toThrow(
      /Linear is not connected/u,
    );
    harness?.cleanup();
    const elsewhere = start({ endpoint: "https://other.test/graphql" });
    await expect(elsewhere.invoke("linear.team.list", {})).rejects.toThrow(
      /No POST destination covers https:\/\/other.test\/graphql/u,
    );
    expect(elsewhere.sent).toHaveLength(0);
  });

  it("covers the endpoint by the longest matching POST prefix only", async () => {
    const h = start({
      destinations: [
        {
          destinationId: "get-only",
          destinationRevision: "r",
          method: "GET",
          url: "https://api.linear.test/",
        },
        {
          destinationId: "short",
          destinationRevision: "r",
          method: "POST",
          url: "https://api.linear.test/",
        },
        {
          destinationId: "long",
          destinationRevision: "r",
          method: "POST",
          url: "https://api.linear.test/graphql",
        },
      ],
    });
    await h.invoke("linear.team.list", {});
    expect(h.sent[0]?.destination).toBe("long");
    expect(h.sent).toHaveLength(1);
  });
});
